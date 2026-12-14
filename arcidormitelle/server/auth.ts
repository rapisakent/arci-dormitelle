import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { Profile, UserRole } from '../src/types';
import { getAppName } from './config';

// Fallback signing key: derived deterministically from server-side secrets when available
// so serverless instances share session verification even if SESSION_SECRET isn't explicitly set.
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  const serverMaterial =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.ADMIN_PASSCODE?.trim() ||
    '';
  if (serverMaterial) {
    return crypto
      .createHmac('sha256', serverMaterial)
      .update('residence-portal-session-signing-key-v1')
      .digest('hex');
  }
  return EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function safeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password cannot exceed 128 characters.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9\s]/.test(password)) return 'Password must include at least one special symbol.';
  return null;
}

export function validateAdminPasswordStrength(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password cannot exceed 128 characters.';
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(password);
  const hasFullComplexity = hasLower && hasUpper && hasDigit && hasSymbol;
  const hasStrongPassphrase = password.length >= 12 && (hasLower || hasUpper) && (hasDigit || hasSymbol);
  if (!hasFullComplexity && !hasStrongPassphrase) {
    return 'Admin password must be at least 12 characters with letters and numbers, or 8+ characters with uppercase, lowercase, number, and symbol.';
  }
  return null;
}

// Sliding-window brute-force protection (5 failures within 15 min -> 5 min lockout)
interface ThrottleEntry {
  failures: number[];
  lockedUntil: number;
}

const MAX_LOGIN_ATTEMPTS = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_DURATION_MS = 5 * 60 * 1000;
const loginThrottleMap = new Map<string, ThrottleEntry>();

function throttleKey(scope: 'admin' | 'tenant', identifier: string): string {
  return `${scope}:${identifier.trim().toLowerCase()}`;
}

export function checkLoginThrottle(
  scope: 'admin' | 'tenant',
  identifier: string
): { blocked: boolean; retryAfterSec: number } {
  const key = throttleKey(scope, identifier);
  const entry = loginThrottleMap.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };
  const now = Date.now();
  if (entry.lockedUntil > now) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
    };
  }
  if (entry.lockedUntil > 0 && entry.lockedUntil <= now) {
    loginThrottleMap.delete(key);
  }
  return { blocked: false, retryAfterSec: 0 };
}

export function recordLoginFailure(
  scope: 'admin' | 'tenant',
  identifier: string
): { locked: boolean; attemptsRemaining: number; retryAfterSec: number } {
  const key = throttleKey(scope, identifier);
  const now = Date.now();
  const entry = loginThrottleMap.get(key) || { failures: [], lockedUntil: 0 };
  entry.failures = entry.failures.filter((ts) => now - ts <= FAILURE_WINDOW_MS);
  entry.failures.push(now);

  if (entry.failures.length >= MAX_LOGIN_ATTEMPTS) {
    entry.lockedUntil = now + LOCKOUT_DURATION_MS;
    loginThrottleMap.set(key, entry);
    return {
      locked: true,
      attemptsRemaining: 0,
      retryAfterSec: Math.ceil(LOCKOUT_DURATION_MS / 1000),
    };
  }

  loginThrottleMap.set(key, entry);
  return {
    locked: false,
    attemptsRemaining: Math.max(0, MAX_LOGIN_ATTEMPTS - entry.failures.length),
    retryAfterSec: 0,
  };
}

export function clearLoginFailures(scope: 'admin' | 'tenant', identifier: string): void {
  loginThrottleMap.delete(throttleKey(scope, identifier));
}

export type TokenAudience = 'admin' | 'tenant';

export interface TokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  aud: TokenAudience;
  jti: string;
  ver: number;
  exp: number;
}

const revokedTokenJtis = new Map<string, number>();
const sessionLastActive = new Map<string, number>();
const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes of inactivity
let tokenVersionResolver: ((sub: string) => number) | null = null;
let profileActiveResolver: ((sub: string) => boolean) | null = null;
let adminEmailResolver: (() => string) | null = null;

export function registerTokenVersionResolver(fn: (sub: string) => number): void {
  tokenVersionResolver = fn;
}

export function registerProfileActiveResolver(fn: (sub: string) => boolean): void {
  profileActiveResolver = fn;
}

export function registerAdminEmailResolver(fn: () => string): void {
  adminEmailResolver = fn;
}

export function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function pruneRevokedTokens(): void {
  const now = Date.now();
  for (const [jti, exp] of revokedTokenJtis.entries()) {
    if (exp <= now) revokedTokenJtis.delete(jti);
  }
  for (const [jti, lastSeen] of sessionLastActive.entries()) {
    if (now - lastSeen > IDLE_TIMEOUT_MS * 4) {
      sessionLastActive.delete(jti);
    }
  }
}

export function signSessionToken(profile: Profile, tokenVersion = 0): string {
  const aud: TokenAudience = profile.role === 'admin' ? 'admin' : 'tenant';
  const jti = crypto.randomUUID();
  const payload: TokenPayload = {
    sub: profile.id,
    email: profile.email,
    role: profile.role,
    aud,
    jti,
    ver: tokenVersion,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours max lifetime
  };
  sessionLastActive.set(jti, Date.now());
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string, touchActivity = true): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.sub || !parsed.role || !parsed.aud || typeof parsed.exp !== 'number') return null;
    const expectedAud: TokenAudience = parsed.role === 'admin' ? 'admin' : 'tenant';
    if (parsed.aud !== expectedAud) return null;
    const now = Date.now();
    if (now > parsed.exp) return null;
    if (parsed.jti && revokedTokenJtis.has(parsed.jti)) return null;
    if (parsed.jti) {
      const lastSeen = sessionLastActive.get(parsed.jti);
      if (lastSeen !== undefined && now - lastSeen > IDLE_TIMEOUT_MS) {
        sessionLastActive.delete(parsed.jti);
        revokedTokenJtis.set(parsed.jti, parsed.exp);
        return null;
      }
      if (touchActivity) {
        sessionLastActive.set(parsed.jti, now);
      }
    }
    if (tokenVersionResolver) {
      const currentVer = tokenVersionResolver(parsed.sub);
      if ((parsed.ver ?? 0) !== currentVer) return null;
    }
    if (profileActiveResolver && !profileActiveResolver(parsed.sub)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface PendingAdminAuthPayload {
  kind: 'pending_admin_passcode';
  sub: string;
  email: string;
  fullName: string;
  avatarUrl?: string | null;
  supabaseUserId?: string | null;
  exp: number;
}

export function signPendingAdminToken(
  input: Omit<PendingAdminAuthPayload, 'kind' | 'exp'>
): string {
  const payload: PendingAdminAuthPayload = {
    kind: 'pending_admin_passcode',
    ...input,
    exp: Date.now() + 1000 * 60 * 5,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyPendingAdminToken(token: string): PendingAdminAuthPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as PendingAdminAuthPayload;
    if (
      parsed.kind !== 'pending_admin_passcode' ||
      !parsed.sub ||
      !parsed.email ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string): void {
  pruneRevokedTokens();
  const payload = verifySessionToken(token, false);
  if (payload?.jti) {
    sessionLastActive.delete(payload.jti);
    revokedTokenJtis.set(payload.jti, payload.exp);
  }
}

export interface AuthenticatedRequest extends Request {
  auth?: TokenPayload;
}

export function extractBearer(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.auth = payload;
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.auth?.role !== 'admin' || req.auth?.aud !== 'admin') {
      res.status(403).json({ error: 'Not authorized. Admin privileges required.' });
      return;
    }
    if (adminEmailResolver) {
      const authorizedEmail = adminEmailResolver().trim().toLowerCase();
      const tokenEmail = (req.auth.email || '').trim().toLowerCase();
      if (authorizedEmail && !safeCompareStrings(tokenEmail, authorizedEmail)) {
        res.status(403).json({ error: 'Not authorized. Restricted to authorized administrator.' });
        return;
      }
    }
    next();
  });
}

export function requireTenant(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.auth?.role !== 'user' || req.auth?.aud !== 'tenant') {
      res.status(403).json({ error: 'Renter account access only.' });
      return;
    }
    next();
  });
}

export function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (token) {
    const payload = verifySessionToken(token);
    if (payload) req.auth = payload;
  }
  next();
}

// ---- Private Payment Proof Signed URL Helpers ----
export function signProofAccessPath(
  rawUrl: string | null | undefined,
  viewerSub: string,
  ttlSeconds = 300
): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/api/files/proofs/') && !trimmed.startsWith('/uploads/proofs/')) {
    return trimmed;
  }
  const basePath = trimmed.split('?')[0];
  const fileName = basePath.split('/').pop() || '';
  if (!fileName) return trimmed;
  const exp = Math.floor(Date.now() / 1000) + Math.max(30, Math.min(3600, ttlSeconds));
  const payload = `${fileName}:${viewerSub}:${exp}`;
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');
  return `/api/files/proofs/${encodeURIComponent(fileName)}?sub=${encodeURIComponent(viewerSub)}&exp=${exp}&sig=${sig}`;
}

export function verifyProofAccessSignature(
  fileName: string,
  sub: string,
  expStr: string,
  sig: string
): boolean {
  if (!fileName || !sub || !expStr || !sig) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) {
    return false;
  }
  const payload = `${fileName}:${sub}:${exp}`;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ---- RFC 6238 TOTP 2FA Helpers for Admin ----
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function generateTotpUri(secret: string, accountEmail: string, issuer = getAppName()): string {
  const label = encodeURIComponent(`${issuer}:${accountEmail}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

export function generateTotpCode(secret: string, timeMs = Date.now(), stepOffset = 0): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timeMs / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export function verifyTotpCode(secret: string, inputCode: string): boolean {
  const clean = (inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const now = Date.now();
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(secret, now, offset);
    if (safeCompareStrings(clean, expected)) return true;
  }
  return false;
}

