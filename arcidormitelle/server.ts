import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import cookieParser from 'cookie-parser';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import {
  AuthenticatedRequest,
  checkLoginThrottle,
  clearLoginFailures,
  extractBearer,
  hashResetToken,
  recordLoginFailure,
  registerAdminEmailResolver,
  registerProfileActiveResolver,
  registerTokenVersionResolver,
  requireAdmin,
  requireAuth,
  requireTenant,
  revokeSessionToken,
  safeCompareStrings,
  signPendingAdminToken,
  signProofAccessPath,
  signSessionToken,
  validateAdminPasswordStrength,
  validatePasswordStrength,
  verifyPassword,
  verifyPendingAdminToken,
  verifyProofAccessSignature,
  verifySessionToken,
} from './server/auth';
import {
  getAdminEmail,
  getAdminPasscode,
  getAppName,
  getDataSlug,
  getPreRegCodePrefix,
  getPublicSupabaseConfig,
  getSiteUrl,
  getSupabaseServiceRoleKey,
  isAuthorizedAdminEmail,
} from './server/config';
import {
  dispatchInquiryEmail,
  getAdminNotifyEmail,
  isSmtpConfigured,
  sendPasswordResetEmail,
  sendVerificationCodeEmail,
} from './server/mailer';
import type { Profile } from './src/types';
import {
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  isAllowedRequestOrigin,
} from './server/oauthHelpers';
import { getCachedOrScanProof, scanReceiptBuffer } from './server/ocr';
import {
  getSupabaseStatus,
  store,
  subscribeNotifications,
  subscribePublicUpdates,
  syncInquiryToSupabase,
} from './server/store';

registerTokenVersionResolver((id) => store.getTokenVersion(id));
registerProfileActiveResolver((id) => store.isProfileActive(id));
registerAdminEmailResolver(() => store.getAuthorizedAdminEmail());
store.ensureTestUserAccount({
  email: 'rapisaken@gmail.com',
  password: 'rapisaken',
  fullName: 'Rapisaken User',
});

const app = express();
app.set('trust proxy', 1);
app.use(cookieParser());

const IS_VERCEL = Boolean(process.env.VERCEL);
const UPLOADS_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), getDataSlug(), 'uploads')
  : path.resolve(process.cwd(), 'data', 'uploads');
const ROOMS_UPLOAD_DIR = path.join(UPLOADS_DIR, 'rooms');
const PROOFS_UPLOAD_DIR = path.join(UPLOADS_DIR, 'proofs');
const QR_UPLOAD_DIR = path.join(UPLOADS_DIR, 'qr');
const REPAIRS_UPLOAD_DIR = path.join(UPLOADS_DIR, 'repairs');
const AVATARS_UPLOAD_DIR = path.join(UPLOADS_DIR, 'avatars');
fs.mkdirSync(ROOMS_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(PROOFS_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(QR_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(REPAIRS_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(AVATARS_UPLOAD_DIR, { recursive: true });

// Public static assets for rooms, QR codes, repairs, and avatars only (payment proofs are kept private)
app.use('/uploads/rooms', express.static(ROOMS_UPLOAD_DIR, { maxAge: '7d' }));
app.use('/uploads/qr', express.static(QR_UPLOAD_DIR, { maxAge: '7d' }));
app.use('/uploads/repairs', express.static(REPAIRS_UPLOAD_DIR, { maxAge: '7d' }));
app.use('/uploads/avatars', express.static(AVATARS_UPLOAD_DIR, { maxAge: '7d' }));

function detectImageExtension(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function isPdfBuffer(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function handleBase64ImageUpload(
  body: unknown,
  targetDir: string,
  publicPrefix: string,
  options?: { maxBytes?: number; allowWebp?: boolean; errorMsg?: string }
): { status: number; payload: Record<string, string> } {
  const maxBytes = options?.maxBytes ?? 5 * 1024 * 1024;
  const allowWebp = options?.allowWebp ?? true;
  const errorMsg = options?.errorMsg || 'Please select a valid image file (PNG or JPG).';

  const parsed = z
    .object({
      dataUrl: z.string().min(32),
      fileName: z.string().max(180).optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return { status: 400, payload: { error: errorMsg } };
  }

  const match = parsed.data.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return { status: 400, payload: { error: errorMsg } };
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return { status: 400, payload: { error: errorMsg } };
  }

  const ext = detectImageExtension(buffer);
  if (!ext || (!allowWebp && ext === 'webp')) {
    return { status: 400, payload: { error: errorMsg } };
  }

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const targetPath = path.resolve(targetDir, fileName);
  if (!targetPath.startsWith(targetDir + path.sep)) {
    return { status: 400, payload: { error: 'Invalid upload file path.' } };
  }

  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(targetPath, buffer);
  return { status: 201, payload: { url: `${publicPrefix}/${fileName}` } };
}

function handlePaymentProofUpload(body: unknown): {
  status: number;
  payload: Record<string, string>;
  buffer?: Buffer;
} {
  const errMsg = 'Upload a valid payment receipt image (JPG or PNG only) under 5 MB.';
  const parsed = z
    .object({
      dataUrl: z.string().min(20),
      fileName: z.string().max(180).optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return { status: 400, payload: { error: errMsg } };
  }

  const match = parsed.data.dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return { status: 400, payload: { error: errMsg } };
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    return { status: 400, payload: { error: errMsg } };
  }

  const ext = detectImageExtension(buffer);
  if (ext !== 'png' && ext !== 'jpg') {
    return { status: 400, payload: { error: errMsg } };
  }

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const targetPath = path.resolve(PROOFS_UPLOAD_DIR, fileName);
  if (!targetPath.startsWith(PROOFS_UPLOAD_DIR + path.sep)) {
    return { status: 400, payload: { error: 'Invalid upload file path.' } };
  }

  fs.mkdirSync(PROOFS_UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(targetPath, buffer);
  return { status: 201, payload: { url: `/api/files/proofs/${fileName}` }, buffer };
}

// Route-specific parsers for uploads before global 1MB parser
app.post('/api/admin/uploads/room-image', express.json({ limit: '8mb' }), requireAdmin, (req, res) => {
  const result = handleBase64ImageUpload(req.body, ROOMS_UPLOAD_DIR, '/uploads/rooms', {
    maxBytes: 5 * 1024 * 1024,
    allowWebp: true,
    errorMsg: 'Upload a valid photo (PNG, JPG, or WebP) under 5 MB.',
  });
  res.status(result.status).json(result.payload);
});

app.delete('/api/admin/uploads/room-image', requireAdmin, (req, res) => {
  const rawUrl =
    (typeof req.body?.url === 'string' && req.body.url) ||
    (typeof req.query?.url === 'string' && req.query.url) ||
    '';
  const cleanPath = rawUrl.trim().split('?')[0];
  if (!cleanPath.startsWith('/uploads/rooms/')) {
    res.status(400).json({ error: 'Invalid room image path.' });
    return;
  }
  const fileName = cleanPath.slice('/uploads/rooms/'.length);
  if (!/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i.test(fileName)) {
    res.status(400).json({ error: 'Invalid room image file name.' });
    return;
  }
  if (store.isRoomImageReferenced(cleanPath)) {
    res.status(409).json({ error: 'This image is still used by an active listing or notice.' });
    return;
  }
  const targetPath = path.resolve(ROOMS_UPLOAD_DIR, fileName);
  if (!targetPath.startsWith(ROOMS_UPLOAD_DIR + path.sep)) {
    res.status(400).json({ error: 'Invalid upload file path.' });
    return;
  }
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
  res.json({ deleted: true });
});

app.post('/api/admin/uploads/payment-qr', express.json({ limit: '8mb' }), requireAdmin, (req, res) => {
  const result = handleBase64ImageUpload(req.body, QR_UPLOAD_DIR, '/uploads/qr', {
    maxBytes: 5 * 1024 * 1024,
    allowWebp: true,
    errorMsg: 'Upload a valid QR image (PNG, JPG, or WebP) under 5 MB.',
  });
  res.status(result.status).json(result.payload);
});

app.post('/api/tenant/uploads/payment-proof', express.json({ limit: '8mb' }), requireTenant, async (req, res) => {
  const result = handlePaymentProofUpload(req.body);
  if (result.status !== 201 || !result.buffer || !result.payload.url) {
    res.status(result.status).json(result.payload);
    return;
  }
  const ocr = await scanReceiptBuffer(result.buffer, result.payload.url);
  res.status(201).json({
    ...result.payload,
    ocr,
  });
});

app.post('/api/tenant/uploads/repair-image', express.json({ limit: '8mb' }), requireTenant, (req, res) => {
  const result = handleBase64ImageUpload(req.body, REPAIRS_UPLOAD_DIR, '/uploads/repairs');
  res.status(result.status).json(result.payload);
});

app.post('/api/tenant/uploads/avatar', express.json({ limit: '4mb' }), requireTenant, (req, res) => {
  const result = handleBase64ImageUpload(req.body, AVATARS_UPLOAD_DIR, '/uploads/avatars', {
    maxBytes: 2 * 1024 * 1024,
    allowWebp: false,
    errorMsg: 'Upload a JPG or PNG photo under 2 MB.',
  });
  res.status(result.status).json(result.payload);
});

// Private access to payment proof files via short-lived signed URL or authenticated session (owner or admin only)
app.get(['/api/files/proofs/:filename', '/uploads/proofs/:filename'], (req: AuthenticatedRequest, res) => {
  const rawName = String(req.params.filename || '');
  if (!/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg)$/.test(rawName)) {
    res.status(400).json({ error: 'Invalid file name.' });
    return;
  }

  const urlCandidates = [`/api/files/proofs/${rawName}`, `/uploads/proofs/${rawName}`];
  const sigSub = typeof req.query.sub === 'string' ? req.query.sub : '';
  const sigExp = typeof req.query.exp === 'string' ? req.query.exp : '';
  const sigToken = typeof req.query.sig === 'string' ? req.query.sig : '';

  let viewerSub: string | null = null;
  let viewerRole: string | null = null;

  if (sigSub || sigExp || sigToken) {
    if (!verifyProofAccessSignature(rawName, sigSub, sigExp, sigToken)) {
      res.status(403).json({ error: 'Receipt link has expired or signature is invalid.' });
      return;
    }
    viewerSub = sigSub;
    viewerRole = store.getUserRole(sigSub);
  } else {
    const bearer = extractBearer(req);
    const cookieToken =
      (req.cookies?.[ADMIN_SESSION_COOKIE] as string | undefined) ||
      (req.cookies?.[TENANT_SESSION_COOKIE] as string | undefined);
    const token = bearer || cookieToken || null;
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const payload = verifySessionToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }
    viewerSub = payload.sub;
    viewerRole = payload.role;
  }

  const allowed = urlCandidates.some((url) =>
    store.canAccessProofFile(url, viewerSub!, viewerRole!)
  );
  if (!allowed) {
    res.status(403).json({ error: 'Not authorized to view this payment receipt.' });
    return;
  }
  const targetPath = path.resolve(PROOFS_UPLOAD_DIR, rawName);
  if (!targetPath.startsWith(PROOFS_UPLOAD_DIR + path.sep) || !fs.existsSync(targetPath)) {
    res.status(404).json({ error: 'Payment proof file not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.sendFile(targetPath);
});

app.use(express.json({ limit: '1mb' }));

// =========================================================================
// 1. PUBLIC CATALOGUE & INQUIRY / APPOINTMENT ROUTES
// =========================================================================

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    supabase: getSupabaseStatus(),
    smtpConfigured: isSmtpConfigured(),
    notifyConfigured: Boolean(getAdminNotifyEmail()),
  });
});

app.get('/api/public/config', async (req, res) => {
  const providerStatus = await resolveAuthProviderStatus();
  res.json({
    appName: store.getSettings().businessName || getAppName(),
    siteUrl: getSiteUrl(req),
    preRegPrefix: getPreRegCodePrefix(),
    googleOAuthEnabled: providerStatus.googleOAuthEnabled,
    directGoogleEnabled: providerStatus.directGoogleEnabled,
    supabaseConfigured: providerStatus.supabaseConfigured,
    supabaseGoogleEnabled: providerStatus.supabaseGoogleEnabled,
    supabaseReachable: providerStatus.supabaseReachable,
    adminPasscodeRequired: Boolean(getAdminPasscode()),
  });
});

app.get('/api/public/rooms', (_req, res) => {
  res.json({ rooms: store.listRooms(false) });
});

app.get('/api/public/dormitelles', (_req, res) => {
  res.json({ dormitelles: store.listDormitelles(false) });
});

app.get('/api/public/settings', (_req, res) => {
  res.json({ settings: store.getSettings() });
});

app.get('/api/public/payment-methods', (_req, res) => {
  res.json({ paymentMethods: store.listPaymentMethods(true) });
});

app.get('/api/public/live', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  const unsubscribe = subscribePublicUpdates((event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  });

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

app.get('/api/public/utilities', (_req, res) => {
  res.json({ utilities: store.listUtilities() });
});

app.get('/api/public/announcements', (_req, res) => {
  res.json({ announcements: store.listAnnouncements(false) });
});

app.get('/api/map/search', async (req, res) => {
  const parsed = z.string().trim().min(2).max(120).safeParse(req.query.q);
  if (!parsed.success) {
    res.json({ results: [] });
    return;
  }
  const query = parsed.data;
  const fetchNominatim = async (countryLimited: boolean) => {
    const params = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      limit: '6',
      q: query,
    });
    if (countryLimited) params.set('countrycodes', 'ph');
    const resp = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: {
        'User-Agent': `ResidencePortal/1.0 (${getSiteUrl(req)})`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return [] as Array<{ display_name?: string; name?: string; lat?: string; lon?: string }>;
    return (await resp.json()) as Array<{ display_name?: string; name?: string; lat?: string; lon?: string }>;
  };

  try {
    let raw = await fetchNominatim(true);
    if (!Array.isArray(raw) || raw.length === 0) {
      raw = await fetchNominatim(false);
    }
    const results = (raw || [])
      .map((item) => ({
        label: item.display_name || item.name || query,
        shortName: item.name || (item.display_name ? item.display_name.split(',')[0] : query),
        lat: Number(item.lat),
        lng: Number(item.lon),
      }))
      .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng));
    res.json({ results });
  } catch {
    res.json({ results: [] });
  }
});

const inquirySchema = z.object({
  inquiryType: z.enum(['appointment', 'reservation', 'service_inquiry']),
  roomId: z.string().uuid().nullable().optional(),
  fullName: z.string().trim().min(2, 'Full name is required').max(120).optional(),
  phone: z.string().trim().min(6, 'Phone number is required').max(40),
  preferredDate: z.string().trim().nullable().optional(),
  preferredTime: z.string().trim().nullable().optional(),
  serviceTopic: z.string().trim().max(120).nullable().optional(),
  message: z.string().trim().min(5, 'Please include a short message').max(2000),
});

app.post('/api/inquiries', requireTenant, async (req: AuthenticatedRequest, res) => {
  const parsed = inquirySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid inquiry submission.' });
    return;
  }

  const profile = store.getProfileById(req.auth!.sub);
  if (!profile) {
    res.status(401).json({ error: 'Renter account not found. Please sign in again.' });
    return;
  }

  const data = parsed.data;
  const recipient = getAdminNotifyEmail();
  let created;
  try {
    created = store.createInquiry(
      {
        inquiryType: data.inquiryType,
        roomId: data.roomId ?? null,
        fullName: data.fullName || profile.fullName,
        email: profile.email,
        phone: data.phone,
        preferredDate: data.preferredDate || null,
        preferredTime: data.preferredTime || null,
        serviceTopic: data.serviceTopic || null,
        message: data.message,
      },
      recipient
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const roomLabel = created.roomNumber ? `${created.roomNumber} · ${created.roomTitle}` : null;
  const emailResult = await dispatchInquiryEmail(created, roomLabel);
  store.updateInquiryEmailResult(created.id, emailResult.emailStatus, emailResult.outboxEntry);
  void syncInquiryToSupabase({ ...created, emailStatus: emailResult.emailStatus });

  res.status(201).json({
    inquiry: { ...created, emailStatus: emailResult.emailStatus },
    emailDelivery: emailResult.outboxEntry.deliveryMode,
  });
});

app.post('/api/public/inquiry-status', (req, res) => {
  const parsed = z
    .object({
      referenceCode: z.string().trim().min(4, 'Reference code is required').max(40),
      email: z.string().trim().email('Valid email address is required'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Reference code and email are required.' });
    return;
  }
  const match = store.lookupPublicInquiry(parsed.data.referenceCode, parsed.data.email);
  if (!match) {
    res.status(404).json({ error: 'No booking or inquiry matched that reference code and email.' });
    return;
  }
  res.json({ inquiry: match });
});

// =========================================================================
// 2. TENANT & ADMIN AUTHENTICATION ROUTES
// =========================================================================

const TENANT_SESSION_COOKIE = 'res_tenant_session';
const ADMIN_SESSION_COOKIE = 'res_admin_session';

interface EmailOtpChallenge {
  id: string;
  purpose: 'register' | 'google';
  email: string;
  codeHash: string;
  expiresAt: number;
  attemptsLeft: number;
  resendAvailableAt: number;
  fullName?: string;
  avatarUrl?: string | null;
  registrationType?: 'new' | 'pre_registered';
  preRegCode?: string;
}

const emailOtpChallenges = new Map<string, EmailOtpChallenge>();

function pruneExpiredOtpChallenges(): void {
  const now = Date.now();
  for (const [id, entry] of emailOtpChallenges.entries()) {
    if (entry.expiresAt <= now) {
      emailOtpChallenges.delete(id);
    }
  }
}

function sanitizePublicProfile(profile: Profile): Profile {
  const copy = { ...profile };
  delete copy.preRegCode;
  return copy;
}

async function createAndDispatchEmailOtp(params: {
  purpose: 'register' | 'google';
  email: string;
  fullName?: string;
  avatarUrl?: string | null;
  registrationType?: 'new' | 'pre_registered';
  preRegCode?: string;
}): Promise<{
  challengeToken: string;
  email: string;
  expiresInSec: number;
  deliveryMode: 'smtp' | 'preview_log';
}> {
  pruneExpiredOtpChallenges();
  const normalizedEmail = params.email.trim().toLowerCase();
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(100000, 1000000));
  const now = Date.now();
  emailOtpChallenges.set(id, {
    id,
    purpose: params.purpose,
    email: normalizedEmail,
    codeHash: hashResetToken(`${id}:${code}`),
    expiresAt: now + 10 * 60 * 1000,
    attemptsLeft: 5,
    resendAvailableAt: now + 30 * 1000,
    fullName: params.fullName,
    avatarUrl: params.avatarUrl ?? null,
    registrationType: params.registrationType,
    preRegCode: params.preRegCode,
  });

  const businessName = store.getSettings().businessName || getAppName();
  const outbox = await sendVerificationCodeEmail(normalizedEmail, code, params.purpose, businessName);
  store.logOutboxEntry(outbox);

  return {
    challengeToken: id,
    email: normalizedEmail,
    expiresInSec: 600,
    deliveryMode: outbox.deliveryMode,
  };
}

function verifyAndConsumeEmailOtp(
  challengeToken: string,
  expectedPurpose: 'register' | 'google',
  code: string,
  expectedEmail?: string | null
): EmailOtpChallenge {
  pruneExpiredOtpChallenges();
  const entry = emailOtpChallenges.get(challengeToken);
  if (!entry || entry.purpose !== expectedPurpose || entry.expiresAt <= Date.now()) {
    throw new Error('Verification code has expired or is invalid. Request a new code.');
  }
  if (expectedEmail && !safeCompareStrings(entry.email, expectedEmail.trim().toLowerCase())) {
    throw new Error('Email address does not match the verification code sent.');
  }
  const cleanCode = code.trim();
  const expectedHash = hashResetToken(`${entry.id}:${cleanCode}`);
  if (!/^\d{6}$/.test(cleanCode) || !safeCompareStrings(entry.codeHash, expectedHash)) {
    entry.attemptsLeft -= 1;
    if (entry.attemptsLeft <= 0) {
      emailOtpChallenges.delete(challengeToken);
      throw new Error('Too many incorrect verification attempts. Request a new 6-digit code.');
    }
    throw new Error(`Incorrect 6-digit verification code. ${entry.attemptsLeft} attempt(s) left.`);
  }
  emailOtpChallenges.delete(challengeToken);
  return entry;
}

function isHttpsRequest(res: express.Response): boolean {
  const req = res.req;
  if (!req) return false;
  if (req.secure) return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function setSessionCookie(res: express.Response, role: 'admin' | 'user', token: string): void {
  const cookieName = role === 'admin' ? ADMIN_SESSION_COOKIE : TENANT_SESSION_COOKIE;
  const maxAgeSec = 12 * 60 * 60;
  const attrs = isHttpsRequest(res)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append('Set-Cookie', `${cookieName}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; ${attrs}`);
}

function clearSessionCookie(res: express.Response, role: 'admin' | 'user'): void {
  const cookieName = role === 'admin' ? ADMIN_SESSION_COOKIE : TENANT_SESSION_COOKIE;
  const attrs = isHttpsRequest(res)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append(
    'Set-Cookie',
    `${cookieName}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${attrs}`
  );
}

async function resolveAuthProviderStatus() {
  const { url, anonKey } = getPublicSupabaseConfig();
  const supabaseConfigured = Boolean(url && anonKey);
  const directGoogleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
  );
  let supabaseGoogleEnabled = false;
  let supabaseReachable = false;

  if (supabaseConfigured) {
    try {
      const resp = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, {
        headers: { apikey: anonKey },
        signal: AbortSignal.timeout(3500),
      });
      if (resp.ok) {
        supabaseReachable = true;
        const settings = (await resp.json()) as { external?: { google?: boolean } };
        supabaseGoogleEnabled = Boolean(settings?.external?.google);
      }
    } catch {
      supabaseReachable = false;
      supabaseGoogleEnabled = false;
    }
  }

  return {
    googleOAuthEnabled: Boolean((supabaseConfigured && supabaseGoogleEnabled) || directGoogleEnabled),
    directGoogleEnabled,
    supabaseConfigured,
    supabaseGoogleEnabled,
    supabaseReachable,
    supabaseUrl: url || null,
    supabaseAnonKey: anonKey || null,
  };
}

app.get('/api/auth/providers', async (_req, res) => {
  res.json(await resolveAuthProviderStatus());
});

// Direct Google OAuth 2.0 fallback when GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET are set
const directGoogleOAuthMeta = new Map<
  string,
  {
    intent: 'admin' | 'tenant';
    mode: 'login' | 'register';
    acceptedAgreement: boolean;
    registrationType?: 'new' | 'pre_registered';
    preRegCode?: string;
    returnTo: string;
    redirectUri: string;
    createdAt: number;
  }
>();

app.get('/api/auth/google', (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    if (req.query.format === 'json') {
      res.status(503).json({
        error: 'Google OAuth is not configured yet. Configure Supabase or GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.',
      });
      return;
    }
    res.redirect('/auth/callback?error=provider_not_enabled');
    return;
  }

  const intent = req.query.intent === 'admin' ? 'admin' : 'tenant';
  const mode = req.query.mode === 'register' ? 'register' : 'login';
  const acceptedAgreement = req.query.acceptedAgreement === 'true';
  const registrationType =
    req.query.registrationType === 'pre_registered' ? 'pre_registered' : 'new';
  const preRegCode = typeof req.query.preRegCode === 'string' ? req.query.preRegCode.trim() : undefined;
  const rawReturnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : '';
  const returnTo = rawReturnTo.startsWith('/') ? rawReturnTo : intent === 'admin' ? '/admin' : '/portal';

  const { state, nonce } = createOAuthState();
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string' && forwardedProto.trim()
      ? forwardedProto.split(',')[0].trim()
      : req.protocol || 'http';
  const reqHost = (req.get('x-forwarded-host') || req.get('host') || '').trim();
  const baseOrigin = reqHost ? `${proto}://${reqHost}`.replace(/\/+$/, '') : getSiteUrl(req).replace(/\/+$/, '');
  const redirectUri = `${baseOrigin}/api/auth/google/callback`;
  const now = Date.now();
  for (const [k, v] of directGoogleOAuthMeta.entries()) {
    if (now - v.createdAt > 10 * 60 * 1000) directGoogleOAuthMeta.delete(k);
  }
  directGoogleOAuthMeta.set(state, {
    intent,
    mode,
    acceptedAgreement,
    registrationType,
    preRegCode,
    returnTo,
    redirectUri,
    createdAt: now,
  });

  const cookieAttrs = isHttpsRequest(res)
    ? 'HttpOnly; Secure; SameSite=Lax'
    : 'HttpOnly; SameSite=Lax';
  res.append(
    'Set-Cookie',
    `${STATE_COOKIE_NAME}=${encodeURIComponent(nonce)}; Path=/; Max-Age=600; ${cookieAttrs}`
  );

  const authParams = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
    access_type: 'online',
  });
  const googleAuthUrl = `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`;

  if (req.query.format === 'json') {
    res.json({ url: googleAuthUrl });
    return;
  }
  res.redirect(googleAuthUrl);
});

app.get('/api/auth/google/callback', async (req, res) => {
  const errParam = typeof req.query.error === 'string' ? req.query.error : '';
  if (errParam) {
    res.redirect(`/auth/callback?error=${encodeURIComponent(errParam)}`);
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const cookieNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
  const meta = directGoogleOAuthMeta.get(state);
  directGoogleOAuthMeta.delete(state);

  if (!code || !state || !consumeOAuthState(state, cookieNonce) || !meta) {
    res.redirect('/auth/callback?error=invalid_grant');
    return;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  if (!clientId || !clientSecret) {
    res.redirect('/auth/callback?error=provider_not_enabled');
    return;
  }

  try {
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: meta.redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const tokenData = (await tokenResp.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      res.redirect(
        `/auth/callback?error=${encodeURIComponent(tokenData.error_description || tokenData.error || 'oauth_exchange_failed')}`
      );
      return;
    }

    const userResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const googleUser = (await userResp.json().catch(() => ({}))) as {
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };
    if (!userResp.ok || !googleUser.email || googleUser.email_verified === false) {
      res.redirect('/auth/callback?error=email_not_confirmed');
      return;
    }

    const normalizedEmail = googleUser.email.trim().toLowerCase();
    const fullName = googleUser.name?.trim() || normalizedEmail.split('@')[0];
    const avatarUrl =
      googleUser.picture && googleUser.picture.startsWith('https://') ? googleUser.picture : null;

    const configuredAdminEmail = getAdminEmail();
    const existingLocal = store.getProfileByEmail(normalizedEmail);
    const isAdminUser = configuredAdminEmail
      ? isAuthorizedAdminEmail(normalizedEmail)
      : existingLocal?.role === 'admin';

    if (isAdminUser) {
      const adminProfile = store.upsertAdminFromVerifiedOAuth({
        email: normalizedEmail,
        fullName,
        avatarUrl,
      });
      if (getAdminPasscode() || store.isAdminTwoFactorEnabled()) {
        const pendingToken = signPendingAdminToken({
          sub: adminProfile.id,
          email: adminProfile.email,
          fullName: adminProfile.fullName,
          avatarUrl: adminProfile.avatarUrl,
        });
        res.redirect(`/auth/callback?pendingAdmin=${encodeURIComponent(pendingToken)}`);
        return;
      }
      store.recordLoginSuccess(adminProfile.id);
      const token = signSessionToken(adminProfile, store.getTokenVersion(adminProfile.id));
      setSessionCookie(res, 'admin', token);
      res.redirect('/admin');
      return;
    }

    if (meta.intent === 'admin') {
      res.redirect(
        `/auth/callback?error=${encodeURIComponent('Not authorized. This Google account does not have administrator privileges.')}`
      );
      return;
    }

    if (meta.mode === 'register' && !meta.acceptedAgreement) {
      res.redirect(`/auth/callback?error=${encodeURIComponent('Please accept the Terms and Conditions.')}`);
      return;
    }

    const profile = store.upsertTenantFromVerifiedOAuth({
      email: normalizedEmail,
      fullName,
      avatarUrl,
      registrationType: meta.registrationType,
      preRegCode: meta.preRegCode,
    });
    store.recordLoginSuccess(profile.id);
    const token = signSessionToken(profile, store.getTokenVersion(profile.id));
    setSessionCookie(res, 'user', token);
    res.redirect(meta.returnTo.startsWith('/portal') ? meta.returnTo : '/portal');
  } catch (err) {
    const msg = (err as Error).message || 'Could not complete Google sign-in.';
    res.redirect(`/auth/callback?error_description=${encodeURIComponent(msg)}`);
  }
});

app.get('/api/auth/admin/status', (_req, res) => {
  res.json(store.getAdminStatus());
});

const adminBootstrapSchema = z.object({
  email: z.string().trim().email(),
  fullName: z.string().trim().min(2).max(100),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

app.post('/api/auth/admin/bootstrap', (req, res) => {
  const parsed = adminBootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
    return;
  }
  const configuredEmail = getAdminEmail();
  if (configuredEmail && !safeCompareStrings(parsed.data.email.trim().toLowerCase(), configuredEmail)) {
    res.status(403).json({
      error: 'Only the configured administrator email can claim admin access.',
    });
    return;
  }
  const pwErr = validateAdminPasswordStrength(parsed.data.password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  try {
    const admin = store.bootstrapAdmin(parsed.data.email, parsed.data.fullName, parsed.data.password);
    const token = signSessionToken(admin, store.getTokenVersion(admin.id));
    setSessionCookie(res, 'admin', token);
    res.status(201).json({ token, user: admin, tenant: null, hasPassword: true, envManaged: false });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  totpCode: z.string().trim().max(12).optional(),
});

app.post('/api/auth/admin/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }

  const { email, password, totpCode } = parsed.data;
  const normalizedInputEmail = email.trim().toLowerCase();
  const throttleId = `${req.ip || 'unknown'}:${normalizedInputEmail}`;
  const throttle = checkLoginThrottle('admin', throttleId);
  if (throttle.blocked) {
    res.status(429).json({
      error: `Too many failed admin sign-in attempts. Please try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      retryAfterSec: throttle.retryAfterSec,
    });
    return;
  }

  const envPass = getAdminPasscode();
  const configuredAdminEmail = getAdminEmail();
  const existingProfile = store.getProfileByEmail(normalizedInputEmail, 'admin');
  const emailMatches = configuredAdminEmail
    ? safeCompareStrings(normalizedInputEmail, configuredAdminEmail)
    : existingProfile?.role === 'admin' || (!existingProfile && Boolean(envPass));

  if (!emailMatches) {
    const fail = recordLoginFailure('admin', throttleId);
    res.status(fail.locked ? 429 : 401).json({
      error: fail.locked
        ? 'Too many failed attempts. Admin login locked for 5 minutes.'
        : `Invalid admin email or password.${fail.attemptsRemaining <= 2 ? ` (${fail.attemptsRemaining} attempt(s) left before temporary lock)` : ''}`,
    });
    return;
  }

  if (envPass && envPass.length > 0) {
    const passMatches = safeCompareStrings(password, envPass);
    if (!passMatches) {
      const fail = recordLoginFailure('admin', throttleId);
      res.status(fail.locked ? 429 : 401).json({
        error: fail.locked
          ? 'Too many failed attempts. Admin login locked for 5 minutes.'
          : `Invalid admin email or password.${fail.attemptsRemaining <= 2 ? ` (${fail.attemptsRemaining} attempt(s) left before temporary lock)` : ''}`,
      });
      return;
    }
    if (store.isAdminTwoFactorEnabled()) {
      if (!totpCode) {
        res.status(401).json({
          requires2FA: true,
          error: 'Enter your 6-digit 2FA authenticator code to finish signing in.',
        });
        return;
      }
      if (!store.verifyAdminLoginTotp(totpCode)) {
        const fail = recordLoginFailure('admin', throttleId);
        res.status(fail.locked ? 429 : 401).json({
          requires2FA: true,
          error: fail.locked
            ? 'Too many failed attempts. Admin login locked for 5 minutes.'
            : 'Invalid 6-digit 2FA code.',
        });
        return;
      }
    }
    clearLoginFailures('admin', throttleId);
    const adminProfile = store.upsertAdminFromVerifiedOAuth({
      email: normalizedInputEmail,
      fullName: existingProfile?.fullName || `${getAppName()} Administrator`,
    });
    store.recordLoginSuccess(adminProfile.id);
    const token = signSessionToken(adminProfile, store.getTokenVersion(adminProfile.id));
    setSessionCookie(res, 'admin', token);
    res.json({ token, user: adminProfile, tenant: null, hasPassword: true, envManaged: true });
    return;
  }

  const profile = existingProfile;
  const hash = profile ? store.getPasswordHash(profile.id) : undefined;
  let passwordVerified = Boolean(profile && profile.role === 'admin' && hash && verifyPassword(password, hash));

  if (!passwordVerified && !hash) {
    const { url, anonKey } = getPublicSupabaseConfig();
    if (url && anonKey) {
      try {
        const sb = createClient(url, anonKey, { auth: { persistSession: false } });
        const { data, error } = await sb.auth.signInWithPassword({
          email: normalizedInputEmail,
          password,
        });
        if (!error && data.user?.email) {
          let isSupaAdmin = isAuthorizedAdminEmail(data.user.email);
          const serviceKey = getSupabaseServiceRoleKey();
          if (!isSupaAdmin && serviceKey) {
            const sbSrv = createClient(url, serviceKey, { auth: { persistSession: false } });
            const { data: supaProf } = await sbSrv
              .from('profiles')
              .select('role')
              .eq('id', data.user.id)
              .maybeSingle();
            if (supaProf?.role === 'admin') {
              isSupaAdmin = true;
            }
          }
          if (isSupaAdmin) {
            passwordVerified = true;
          }
        }
      } catch {
        // Fallback to invalid credentials error below
      }
    }
  }

  if (!passwordVerified) {
    const fail = recordLoginFailure('admin', throttleId);
    res.status(fail.locked ? 429 : 401).json({
      error: fail.locked
        ? 'Too many failed attempts. Admin login locked for 5 minutes.'
        : `Invalid admin email or password.${fail.attemptsRemaining <= 2 ? ` (${fail.attemptsRemaining} attempt(s) left before temporary lock)` : ''}`,
    });
    return;
  }

  const verifiedAdmin =
    profile && profile.role === 'admin'
      ? profile
      : store.upsertAdminFromVerifiedOAuth({
          email: normalizedInputEmail,
          fullName: `${getAppName()} Administrator`,
        });

  if (store.isAdminTwoFactorEnabled()) {
    if (!totpCode) {
      res.status(401).json({
        requires2FA: true,
        error: 'Enter your 6-digit 2FA authenticator code to finish signing in.',
      });
      return;
    }
    if (!store.verifyAdminLoginTotp(totpCode)) {
      const fail = recordLoginFailure('admin', throttleId);
      res.status(fail.locked ? 429 : 401).json({
        requires2FA: true,
        error: fail.locked
          ? 'Too many failed attempts. Admin login locked for 5 minutes.'
          : 'Invalid 6-digit 2FA code.',
      });
      return;
    }
  }

  clearLoginFailures('admin', throttleId);
  store.recordLoginSuccess(verifiedAdmin.id);
  const token = signSessionToken(verifiedAdmin, store.getTokenVersion(verifiedAdmin.id));
  setSessionCookie(res, 'admin', token);
  res.json({ token, user: verifiedAdmin, tenant: null, hasPassword: true, envManaged: false });
});

const requestEmailCodeSchema = z.object({
  email: z.string().trim().email('Enter a valid Gmail or email address.'),
  registrationType: z.enum(['new', 'pre_registered']).optional(),
  preRegCode: z.string().trim().max(32).optional(),
});

app.post('/api/auth/tenant/request-email-code', async (req, res) => {
  const parsed = requestEmailCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
    return;
  }

  const normalizedEmail = parsed.data.email.trim().toLowerCase();
  if (store.isEmailReservedForAdmin(normalizedEmail)) {
    res.status(403).json({ error: 'This email is reserved and cannot be used for a resident account.' });
    return;
  }

  const throttleId = `${req.ip || 'unknown'}:otp:${normalizedEmail}`;
  const throttle = checkLoginThrottle('tenant', throttleId);
  if (throttle.blocked) {
    res.status(429).json({
      error: `Too many verification requests. Try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      retryAfterSec: throttle.retryAfterSec,
    });
    return;
  }

  const regType = parsed.data.registrationType || 'new';
  const preRegCode = parsed.data.preRegCode?.trim() || '';

  if (regType === 'pre_registered') {
    if (!preRegCode) {
      res.status(400).json({ error: 'Enter the pre-registration code provided by your dormitory admin.' });
      return;
    }
    const matchedPreReg = store.findUnclaimedProfileByPreRegCode(preRegCode);
    if (!matchedPreReg) {
      recordLoginFailure('tenant', throttleId);
      res.status(404).json({
        error: `Invalid or already claimed pre-registration code. Check the ${getPreRegCodePrefix()}-XXXX-XXXX code with your admin.`,
      });
      return;
    }
    const existingByEmail = store.getProfileByEmail(normalizedEmail);
    if (existingByEmail && existingByEmail.id !== matchedPreReg.id) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
  } else {
    const existingByEmail = store.getProfileByEmail(normalizedEmail);
    if (existingByEmail && !existingByEmail.isManualPendingClaim) {
      res.status(409).json({ error: 'An account with this email already exists. Log in instead.' });
      return;
    }
  }

  clearLoginFailures('tenant', throttleId);
  const issued = await createAndDispatchEmailOtp({
    purpose: 'register',
    email: normalizedEmail,
    registrationType: regType,
    preRegCode: preRegCode || undefined,
  });

  res.json({
    ok: true,
    ...issued,
  });
});

app.post('/api/auth/tenant/resend-email-code', async (req, res) => {
  const parsed = z
    .object({ challengeToken: z.string().min(10, 'Invalid verification session.') })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid verification session.' });
    return;
  }
  pruneExpiredOtpChallenges();
  const entry = emailOtpChallenges.get(parsed.data.challengeToken);
  if (!entry || entry.expiresAt <= Date.now()) {
    res.status(400).json({ error: 'Verification session expired. Please restart sign-up or Google sign-in.' });
    return;
  }
  const waitMs = entry.resendAvailableAt - Date.now();
  if (waitMs > 0) {
    res.status(429).json({
      error: `Please wait ${Math.ceil(waitMs / 1000)} seconds before requesting a new code.`,
    });
    return;
  }
  const code = String(crypto.randomInt(100000, 1000000));
  const now = Date.now();
  entry.codeHash = hashResetToken(`${entry.id}:${code}`);
  entry.expiresAt = now + 10 * 60 * 1000;
  entry.attemptsLeft = 5;
  entry.resendAvailableAt = now + 30 * 1000;

  const businessName = store.getSettings().businessName || getAppName();
  const outbox = await sendVerificationCodeEmail(entry.email, code, entry.purpose, businessName);
  store.logOutboxEntry(outbox);

  res.json({
    ok: true,
    challengeToken: entry.id,
    email: entry.email,
    expiresInSec: 600,
    deliveryMode: outbox.deliveryMode,
  });
});

const tenantRegisterSchema = z.object({
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  phone: z.string().trim().max(40).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  acceptedAgreement: z
    .boolean()
    .refine((v) => v === true, 'Please accept the Terms and Conditions.'),
  registrationType: z.enum(['new', 'pre_registered']).optional(),
  preRegCode: z.string().trim().max(32).optional(),
  challengeToken: z.string().min(10, 'Send a verification code to your email first.'),
  emailCode: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code sent to your email.'),
});

app.post('/api/auth/tenant/register', (req, res) => {
  const parsed = tenantRegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
    return;
  }
  const pwErr = validatePasswordStrength(parsed.data.password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  let challenge: EmailOtpChallenge;
  try {
    challenge = verifyAndConsumeEmailOtp(
      parsed.data.challengeToken,
      'register',
      parsed.data.emailCode,
      parsed.data.email
    );
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  try {
    const profile = store.registerTenantAccount({
      ...parsed.data,
      registrationType: parsed.data.registrationType || challenge.registrationType,
      preRegCode: parsed.data.preRegCode || challenge.preRegCode,
    });
    const tenant = store.getTenantByProfileId(profile.id) || null;
    const token = signSessionToken(profile, store.getTokenVersion(profile.id));
    setSessionCookie(res, 'user', token);
    res.status(201).json({ token, user: sanitizePublicProfile(profile), tenant, hasPassword: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

const claimByNameSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(60),
  lastName: z.string().trim().min(1, 'Last name is required').max(60),
  email: z.string().trim().email('Valid email is required'),
  phone: z.string().trim().max(40).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  acceptedAgreement: z
    .boolean()
    .refine((v) => v === true, 'Please accept the Terms and Conditions.'),
});

app.post('/api/auth/tenant/claim-by-name', (req, res) => {
  const parsed = claimByNameSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid details.' });
    return;
  }
  const throttleId = `${req.ip || 'unknown'}:claim:${parsed.data.firstName.toLowerCase()}:${parsed.data.lastName.toLowerCase()}`;
  const throttle = checkLoginThrottle('tenant', throttleId);
  if (throttle.blocked) {
    res.status(429).json({
      error: `Too many attempts. Please try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      retryAfterSec: throttle.retryAfterSec,
    });
    return;
  }
  const pwErr = validatePasswordStrength(parsed.data.password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  try {
    const profile = store.claimManualTenantByName(parsed.data);
    clearLoginFailures('tenant', throttleId);
    const tenant = store.getTenantByProfileId(profile.id) || null;
    const token = signSessionToken(profile, store.getTokenVersion(profile.id));
    setSessionCookie(res, 'user', token);
    res.json({ token, user: sanitizePublicProfile(profile), tenant, hasPassword: true });
  } catch (err) {
    recordLoginFailure('tenant', throttleId);
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/tenant/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }
  const normalizedEmail = parsed.data.email.trim().toLowerCase();
  const throttleId = `${req.ip || 'unknown'}:${normalizedEmail}`;
  const throttle = checkLoginThrottle('tenant', throttleId);
  if (throttle.blocked) {
    res.status(429).json({
      error: `Too many failed sign-in attempts. Please try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      retryAfterSec: throttle.retryAfterSec,
    });
    return;
  }

  let profile = store.getProfileByEmail(normalizedEmail, 'user');
  if (profile && profile.isActive === false) {
    res.status(403).json({ error: 'This account has been deactivated. Please contact the residence management.' });
    return;
  }

  const hash = profile ? store.getPasswordHash(profile.id) : undefined;
  let verified = Boolean(profile && hash && verifyPassword(parsed.data.password, hash));

  if (!verified && isAuthorizedAdminEmail(normalizedEmail)) {
    res.status(403).json({ error: 'Invalid email or password.' });
    return;
  }

  if (!verified && !hash) {
    const { url, anonKey } = getPublicSupabaseConfig();
    if (url && anonKey) {
      try {
        const sb = createClient(url, anonKey, { auth: { persistSession: false } });
        const { data, error } = await sb.auth.signInWithPassword({
          email: normalizedEmail,
          password: parsed.data.password,
        });
        if (error) {
          const msgLower = error.message.toLowerCase();
          if (msgLower.includes('email not confirmed') || msgLower.includes('not confirmed')) {
            res.status(401).json({
              needsEmailConfirmation: true,
              error: 'Please check your email and click the confirmation link before logging in.',
            });
            return;
          }
        } else if (data.user?.email) {
          if (!data.user.email_confirmed_at) {
            res.status(401).json({
              needsEmailConfirmation: true,
              error: 'Please check your email and click the confirmation link before logging in.',
            });
            return;
          }
          const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
          const rawName =
            (typeof meta.full_name === 'string' && meta.full_name) ||
            (typeof meta.name === 'string' && meta.name) ||
            normalizedEmail.split('@')[0];
          const rawAvatar =
            typeof meta.avatar_url === 'string'
              ? meta.avatar_url
              : typeof meta.picture === 'string'
              ? meta.picture
              : null;
          profile = store.upsertTenantFromVerifiedOAuth({
            supabaseUserId: data.user.id,
            email: normalizedEmail,
            fullName: rawName,
            avatarUrl: rawAvatar && rawAvatar.startsWith('https://') ? rawAvatar : null,
          });
          verified = true;
        }
      } catch {
        // Fallback to standard invalid credentials response
      }
    }
  }

  if (!profile || !verified) {
    const fail = recordLoginFailure('tenant', throttleId);
    res.status(fail.locked ? 429 : 401).json({
      error: fail.locked
        ? 'Too many failed attempts. Please wait 5 minutes before trying again.'
        : `Invalid email or password.${fail.attemptsRemaining <= 2 ? ` (${fail.attemptsRemaining} attempt(s) left)` : ''}`,
    });
    return;
  }

  clearLoginFailures('tenant', throttleId);
  store.recordLoginSuccess(profile.id);
  const tenant = store.getTenantByProfileId(profile.id) || null;
  const token = signSessionToken(profile, store.getTokenVersion(profile.id));
  setSessionCookie(res, 'user', token);
  res.json({ token, user: sanitizePublicProfile(profile), tenant, hasPassword: Boolean(store.getPasswordHash(profile.id)) });
});

async function syncSupabaseAdminRole(opts: {
  supabaseUserId: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
}): Promise<void> {
  const { url } = getPublicSupabaseConfig();
  const serviceKey = getSupabaseServiceRoleKey();
  if (!url || !serviceKey) return;
  try {
    const sbSrv = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data: existingSupa } = await sbSrv
      .from('profiles')
      .select('id, full_name, avatar_url, role')
      .eq('id', opts.supabaseUserId)
      .maybeSingle();
    if (!existingSupa) {
      await sbSrv.from('profiles').insert({
        id: opts.supabaseUserId,
        full_name: opts.fullName,
        email: opts.email,
        avatar_url: opts.avatarUrl,
        role: 'admin',
      });
    } else {
      const patch: Record<string, string> = {};
      if (existingSupa.role !== 'admin') patch.role = 'admin';
      if (!existingSupa.full_name && opts.fullName) patch.full_name = opts.fullName;
      if (!existingSupa.avatar_url && opts.avatarUrl) patch.avatar_url = opts.avatarUrl;
      if (Object.keys(patch).length > 0) {
        await sbSrv.from('profiles').update(patch).eq('id', opts.supabaseUserId);
      }
    }
    await sbSrv
      .from('user_roles')
      .upsert({ user_id: opts.supabaseUserId, role: 'admin' }, { onConflict: 'user_id' });
  } catch (syncErr) {
    console.warn('Supabase admin profiles sync skipped:', syncErr);
  }
}

// Unified Supabase Auth exchange (Google OAuth & Email/Password):
// Determines role server-side from ADMIN_EMAIL / profiles.role, issues role-scoped session cookie,
// and optionally enforces ADMIN_PASSCODE + 2FA before granting admin access.
async function handleSupabaseExchange(req: express.Request, res: express.Response): Promise<void> {
  const parsed = z
    .object({
      accessToken: z.string().min(10).max(8192),
      mode: z.enum(['login', 'register']).optional(),
      intent: z.enum(['admin', 'tenant']).optional(),
      acceptedAgreement: z.boolean().optional(),
      registrationType: z.enum(['new', 'pre_registered']).optional(),
      preRegCode: z.string().trim().max(32).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing Supabase access token.' });
    return;
  }

  const { url, anonKey } = getPublicSupabaseConfig();
  const serviceKey = getSupabaseServiceRoleKey();
  const verifyKey = serviceKey || anonKey;
  if (!url || !verifyKey) {
    res.status(503).json({ error: 'Supabase authentication is not configured yet on this server.' });
    return;
  }

  try {
    const sbAuth = createClient(url, verifyKey, { auth: { persistSession: false } });
    const { data, error } = await sbAuth.auth.getUser(parsed.data.accessToken);
    if (error || !data.user || !data.user.email) {
      res.status(401).json({ error: 'Your sign-in session is invalid or expired. Please sign in again.' });
      return;
    }

    const supaUser = data.user;
    const normalizedEmail = data.user.email.trim().toLowerCase();
    const isGoogleIdentity = Boolean(
      supaUser.identities?.some((ident) => ident.provider === 'google') ||
        supaUser.app_metadata?.provider === 'google'
    );
    if (!supaUser.email_confirmed_at && !isGoogleIdentity) {
      res.status(401).json({
        error: 'Please check your email and click the confirmation link before logging in.',
      });
      return;
    }

    const meta = (supaUser.user_metadata || {}) as Record<string, unknown>;
    const rawName =
      (typeof meta.full_name === 'string' && meta.full_name) ||
      (typeof meta.name === 'string' && meta.name) ||
      (typeof meta.user_name === 'string' && meta.user_name) ||
      normalizedEmail.split('@')[0];
    const rawAvatar =
      typeof meta.avatar_url === 'string'
        ? meta.avatar_url
        : typeof meta.picture === 'string'
        ? meta.picture
        : null;
    const avatarUrl =
      rawAvatar && rawAvatar.startsWith('https://') ? rawAvatar : null;

    const sbProfileClient = serviceKey
      ? createClient(url, serviceKey, { auth: { persistSession: false } })
      : createClient(url, anonKey, {
          auth: { persistSession: false },
          global: { headers: { Authorization: `Bearer ${parsed.data.accessToken}` } },
        });

    let supaProfileRole: string | null = null;
    let existingSupaProfile: { id: string; full_name?: string | null; avatar_url?: string | null; role?: string | null } | null = null;
    try {
      const { data: profData } = await sbProfileClient
        .from('profiles')
        .select('id, full_name, avatar_url, role')
        .eq('id', supaUser.id)
        .maybeSingle();
      if (profData) {
        existingSupaProfile = profData;
        supaProfileRole = typeof profData.role === 'string' ? profData.role : null;
      }
      if (serviceKey && supaProfileRole !== 'admin') {
        const { data: roleRow } = await sbProfileClient
          .from('user_roles')
          .select('role')
          .eq('user_id', supaUser.id)
          .maybeSingle();
        if (roleRow?.role === 'admin') {
          supaProfileRole = 'admin';
        }
      }
    } catch {
      // Optional Supabase profile lookup skipped when table not yet provisioned
    }

    const existingLocal =
      store.getProfileBySupabaseUserId(supaUser.id) ||
      store.getProfileByEmail(normalizedEmail);

    const configuredAdminEmail = getAdminEmail();
    const isAdminUser = configuredAdminEmail
      ? isAuthorizedAdminEmail(normalizedEmail)
      : supaProfileRole === 'admin' || existingLocal?.role === 'admin';

    if (isAdminUser) {
      const adminProfile = store.upsertAdminFromVerifiedOAuth({
        supabaseUserId: supaUser.id,
        email: normalizedEmail,
        fullName: rawName,
        avatarUrl,
      });

      const requiresPasscode = Boolean(getAdminPasscode());
      const requires2FA = store.isAdminTwoFactorEnabled();
      if (requiresPasscode || requires2FA) {
        const pendingToken = signPendingAdminToken({
          sub: adminProfile.id,
          email: adminProfile.email,
          fullName: adminProfile.fullName,
          avatarUrl: adminProfile.avatarUrl,
          supabaseUserId: supaUser.id,
        });
        res.json({
          ok: true,
          role: 'admin',
          redirectTo: '/admin',
          requiresAdminPasscode: requiresPasscode,
          requires2FA,
          pendingToken,
          user: adminProfile,
          tenant: null,
        });
        return;
      }

      await syncSupabaseAdminRole({
        supabaseUserId: supaUser.id,
        email: normalizedEmail,
        fullName: adminProfile.fullName,
        avatarUrl,
      });

      store.recordLoginSuccess(adminProfile.id);
      const token = signSessionToken(adminProfile, store.getTokenVersion(adminProfile.id));
      setSessionCookie(res, 'admin', token);
      res.json({
        ok: true,
        role: 'admin',
        redirectTo: '/admin',
        token,
        user: adminProfile,
        tenant: null,
        hasPassword: Boolean(store.getPasswordHash(adminProfile.id)),
        envManaged: false,
      });
      return;
    }

    if (parsed.data.intent === 'admin') {
      res.status(403).json({
        error: 'Not authorized. This account does not have administrator privileges.',
        role: 'user',
        redirectTo: '/portal',
      });
      return;
    }

    if (parsed.data.mode === 'register' && parsed.data.acceptedAgreement !== true) {
      res.status(400).json({ error: 'Please accept the Terms and Conditions.' });
      return;
    }

    if (existingLocal && existingLocal.isActive === false) {
      res.status(403).json({ error: 'This renter account has been deactivated. Please contact the administrator.' });
      return;
    }

    if (parsed.data.registrationType === 'pre_registered') {
      const codeInput = (parsed.data.preRegCode || '').trim();
      if (!codeInput) {
        res.status(400).json({ error: 'Enter the pre-registration code provided by your dormitory admin.' });
        return;
      }
      const matched = store.findUnclaimedProfileByPreRegCode(codeInput);
      if (!matched) {
        res.status(404).json({
          error: `Invalid or already claimed pre-registration code. Check the ${getPreRegCodePrefix()}-XXXX-XXXX code from your admin.`,
        });
        return;
      }
      if (existingLocal && existingLocal.id !== matched.id) {
        res.status(409).json({ error: 'This Google email is already linked to another account.' });
        return;
      }
    }

    const profile = store.upsertTenantFromVerifiedOAuth({
      supabaseUserId: supaUser.id,
      email: normalizedEmail,
      fullName: rawName,
      avatarUrl,
      registrationType: parsed.data.registrationType,
      preRegCode: parsed.data.preRegCode?.trim() || undefined,
    });
    store.recordLoginSuccess(profile.id);

    try {
      if (!existingSupaProfile && serviceKey) {
        await sbProfileClient.from('profiles').insert({
          id: supaUser.id,
          full_name: profile.fullName,
          email: normalizedEmail,
          avatar_url: avatarUrl,
          role: 'user',
        });
      } else if (existingSupaProfile) {
        const patch: Record<string, string> = {};
        if (!existingSupaProfile.full_name && profile.fullName) {
          patch.full_name = profile.fullName;
        }
        if (!existingSupaProfile.avatar_url && avatarUrl) {
          patch.avatar_url = avatarUrl;
        }
        if (Object.keys(patch).length > 0) {
          await sbProfileClient.from('profiles').update(patch).eq('id', supaUser.id);
        }
      }
    } catch (syncErr) {
      console.warn('Supabase profiles sync skipped:', syncErr);
    }

    const tenant = store.getTenantByProfileId(profile.id) || null;
    const token = signSessionToken(profile, store.getTokenVersion(profile.id));
    setSessionCookie(res, 'user', token);
    res.json({
      ok: true,
      role: 'user',
      redirectTo: '/portal',
      token,
      user: sanitizePublicProfile(profile),
      tenant,
      hasPassword: Boolean(store.getPasswordHash(profile.id)),
    });
  } catch (err) {
    const msg = (err as Error).message || 'Could not complete sign-in.';
    res.status(msg.includes('Admin') || msg.includes('administrator') || msg.includes('deactivated') ? 403 : 400).json({ error: msg });
  }
}

app.post('/api/auth/supabase-exchange', (req, res) => {
  void handleSupabaseExchange(req, res);
});

app.post('/api/auth/tenant/supabase-exchange', (req, res) => {
  void handleSupabaseExchange(req, res);
});

app.post('/api/auth/admin/verify-passcode', async (req, res) => {
  const parsed = z
    .object({
      pendingToken: z.string().min(10, 'Invalid verification session.'),
      passcode: z.string().optional(),
      totpCode: z.string().trim().max(12).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification input.' });
    return;
  }

  const pending = verifyPendingAdminToken(parsed.data.pendingToken);
  if (!pending) {
    res.status(401).json({ error: 'Verification session expired. Please sign in with Google again.' });
    return;
  }

  const throttleId = `${req.ip || 'unknown'}:passcode:${pending.email.toLowerCase()}`;
  const throttle = checkLoginThrottle('admin', throttleId);
  if (throttle.blocked) {
    res.status(429).json({
      error: `Too many failed verification attempts. Try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      retryAfterSec: throttle.retryAfterSec,
    });
    return;
  }

  const configuredPasscode = getAdminPasscode();
  if (configuredPasscode) {
    const provided = parsed.data.passcode || '';
    if (!provided || !safeCompareStrings(provided, configuredPasscode)) {
      const fail = recordLoginFailure('admin', throttleId);
      res.status(fail.locked ? 429 : 401).json({
        requiresAdminPasscode: true,
        error: fail.locked
          ? 'Too many failed attempts. Admin login locked for 5 minutes.'
          : `Incorrect admin passcode.${fail.attemptsRemaining <= 2 ? ` (${fail.attemptsRemaining} attempt(s) left)` : ''}`,
      });
      return;
    }
  }

  if (store.isAdminTwoFactorEnabled()) {
    if (!parsed.data.totpCode) {
      res.status(401).json({
        requires2FA: true,
        error: 'Enter your 6-digit 2FA authenticator code to finish signing in.',
      });
      return;
    }
    if (!store.verifyAdminLoginTotp(parsed.data.totpCode)) {
      const fail = recordLoginFailure('admin', throttleId);
      res.status(fail.locked ? 429 : 401).json({
        requires2FA: true,
        error: fail.locked
          ? 'Too many failed attempts. Admin login locked for 5 minutes.'
          : 'Invalid 6-digit 2FA code.',
      });
      return;
    }
  }

  clearLoginFailures('admin', throttleId);
  const adminProfile = store.upsertAdminFromVerifiedOAuth({
    supabaseUserId: pending.supabaseUserId,
    email: pending.email,
    fullName: pending.fullName,
    avatarUrl: pending.avatarUrl,
  });

  if (pending.supabaseUserId) {
    await syncSupabaseAdminRole({
      supabaseUserId: pending.supabaseUserId,
      email: pending.email,
      fullName: adminProfile.fullName,
      avatarUrl: pending.avatarUrl || null,
    });
  }

  store.recordLoginSuccess(adminProfile.id);
  const token = signSessionToken(adminProfile, store.getTokenVersion(adminProfile.id));
  setSessionCookie(res, 'admin', token);
  res.json({
    ok: true,
    role: 'admin',
    redirectTo: '/admin',
    token,
    user: adminProfile,
    tenant: null,
    hasPassword: Boolean(store.getPasswordHash(adminProfile.id)),
    envManaged: Boolean(configuredPasscode),
  });
});

app.get('/api/auth/me', (req, res) => {
  const scope = req.query.scope === 'admin' ? 'admin' : req.query.scope === 'tenant' ? 'tenant' : null;
  const bearerToken = extractBearer(req);
  const cookieToken =
    scope === 'admin'
      ? (req.cookies?.[ADMIN_SESSION_COOKIE] as string | undefined)
      : scope === 'tenant'
      ? (req.cookies?.[TENANT_SESSION_COOKIE] as string | undefined)
      : ((req.cookies?.[ADMIN_SESSION_COOKIE] || req.cookies?.[TENANT_SESSION_COOKIE]) as string | undefined);
  const token = bearerToken || cookieToken || null;

  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const payload = verifySessionToken(token);
  if (!payload) {
    if (scope === 'admin') clearSessionCookie(res, 'admin');
    if (scope === 'tenant') clearSessionCookie(res, 'user');
    res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
    return;
  }
  if (scope === 'admin' && payload.role !== 'admin') {
    res.status(403).json({ error: 'Admin account required.' });
    return;
  }
  if (scope === 'tenant' && payload.role !== 'user') {
    res.status(403).json({ error: 'User account required.' });
    return;
  }

  const configuredAdminEmail = getAdminEmail();
  const envManaged = Boolean(payload.role === 'admin' && getAdminPasscode());
  let profile = store.getProfileById(payload.sub);
  if (!profile && envManaged && payload.sub === '11111111-1111-4111-8111-111111111101') {
    profile = {
      id: '11111111-1111-4111-8111-111111111101',
      fullName: `${getAppName()} Administrator`,
      email: configuredAdminEmail || payload.email,
      phone: null,
      role: 'admin',
      createdAt: new Date().toISOString(),
    };
  }
  if (!profile) {
    res.status(404).json({ error: 'User profile not found.' });
    return;
  }
  if (
    payload.role === 'admin' &&
    configuredAdminEmail &&
    !safeCompareStrings((profile.email || '').trim().toLowerCase(), configuredAdminEmail)
  ) {
    clearSessionCookie(res, 'admin');
    res.status(403).json({ error: 'Not authorized. Restricted to authorized administrator.' });
    return;
  }
  const tenant = profile.role === 'user' ? store.getTenantByProfileId(profile.id) || null : null;
  res.json({
    token,
    user: profile.role === 'user' ? sanitizePublicProfile(profile) : profile,
    tenant,
    hasPassword: envManaged ? true : Boolean(store.getPasswordHash(profile.id)),
    envManaged,
  });
});

app.post('/api/auth/logout', (req, res) => {
  const bearerToken = extractBearer(req);
  if (!bearerToken && !isAllowedRequestOrigin(req.headers.origin, req.get('x-forwarded-host') || req.get('host'))) {
    res.status(403).json({ error: 'Forbidden origin.' });
    return;
  }
  const bodyScope =
    req.body && typeof req.body === 'object' && (req.body as { scope?: string }).scope === 'admin'
      ? 'admin'
      : req.body && typeof req.body === 'object' && (req.body as { scope?: string }).scope === 'tenant'
      ? 'tenant'
      : null;

  const tenantCookie = req.cookies?.[TENANT_SESSION_COOKIE] as string | undefined;
  const adminCookie = req.cookies?.[ADMIN_SESSION_COOKIE] as string | undefined;

  if (bearerToken) {
    const payload = verifySessionToken(bearerToken, false);
    revokeSessionToken(bearerToken);
    if (payload?.role === 'admin' || bodyScope === 'admin') {
      clearSessionCookie(res, 'admin');
    } else {
      clearSessionCookie(res, 'user');
    }
  } else if (bodyScope === 'admin') {
    if (adminCookie) revokeSessionToken(adminCookie);
    clearSessionCookie(res, 'admin');
  } else if (bodyScope === 'tenant') {
    if (tenantCookie) revokeSessionToken(tenantCookie);
    clearSessionCookie(res, 'user');
  } else {
    if (tenantCookie) revokeSessionToken(tenantCookie);
    if (adminCookie) revokeSessionToken(adminCookie);
    clearSessionCookie(res, 'user');
    clearSessionCookie(res, 'admin');
  }
  res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, (req: AuthenticatedRequest, res) => {
  const token = extractBearer(req);
  if (token) revokeSessionToken(token);
  store.bumpTokenVersion(req.auth!.sub);
  clearSessionCookie(res, req.auth!.role);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      currentPassword: z.string().optional(),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
    return;
  }
  const pwErr =
    req.auth!.role === 'admin'
      ? validateAdminPasswordStrength(parsed.data.newPassword)
      : validatePasswordStrength(parsed.data.newPassword);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  try {
    const nextVersion = store.changePassword(
      req.auth!.sub,
      parsed.data.currentPassword || '',
      parsed.data.newPassword
    );
    const profile = store.getProfileById(req.auth!.sub);
    const freshToken = profile ? signSessionToken(profile, nextVersion) : undefined;
    if (profile && freshToken) {
      setSessionCookie(res, profile.role, freshToken);
    }
    res.json({ ok: true, token: freshToken });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email('Enter a valid email address.') }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
    return;
  }
  const originBase = getSiteUrl(req);
  const issued = store.requestPasswordReset(parsed.data.email, originBase);
  if (issued) {
    const outbox = await sendPasswordResetEmail(issued.email, issued.resetUrl, issued.businessName);
    store.logOutboxEntry(outbox);
  }
  // Always return a neutral message so email existence cannot be enumerated
  res.json({ message: 'If the email is registered, a link was sent.' });
});

app.post('/api/auth/reset-password', (req, res) => {
  const parsed = z
    .object({
      token: z.string().min(16, 'Invalid reset token.'),
      newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password reset input.' });
    return;
  }
  try {
    store.resetPasswordWithToken(parsed.data.token, parsed.data.newPassword);
    res.json({ ok: true, message: 'Password updated. You can now log in.' });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/auth/admin/profile', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      fullName: z.string().trim().min(2, 'Full name is required').max(100).optional(),
      email: z.string().trim().email('Valid email is required').optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update.' });
    return;
  }
  const configuredAdminEmail = getAdminEmail();
  if (
    parsed.data.email &&
    configuredAdminEmail &&
    !safeCompareStrings(parsed.data.email.trim().toLowerCase(), configuredAdminEmail)
  ) {
    res.status(403).json({ error: 'Administrator email is locked to the authorized owner account.' });
    return;
  }
  try {
    const updated = store.updateAdminProfile(req.auth!.sub, parsed.data);
    const token = signSessionToken(updated, store.getTokenVersion(updated.id));
    setSessionCookie(res, 'admin', token);
    res.json({ token, user: updated, tenant: null, hasPassword: true, envManaged: false });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// =========================================================================
// 3. TENANT PORTAL PROTECTED ROUTES
// =========================================================================

const avatarUrlSchema = z
  .string()
  .trim()
  .max(400)
  .refine(
    (val) => val.startsWith('/uploads/avatars/') || val.startsWith('https://'),
    'Invalid profile photo URL.'
  )
  .nullable()
  .optional();

const onboardingSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  avatarUrl: avatarUrlSchema,
  birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid birthdate.').optional(),
  address: z.string().trim().min(5, 'Enter your home address.').max(240).optional(),
  schoolOrWorkplace: z.string().trim().max(160).optional(),
  emergencyContactName: z.string().trim().min(2, 'Emergency contact name is required.').max(120),
  emergencyRelationship: z.string().trim().min(2, 'Emergency contact relationship is required.').max(80).optional(),
  emergencyContactPhone: z.string().trim().min(6, 'Emergency contact phone is required.').max(40),
  guardianName: z.string().trim().max(120).nullable().optional(),
  guardianMobile: z.string().trim().max(40).nullable().optional(),
});

app.patch('/api/tenant/avatar', requireTenant, (req: AuthenticatedRequest, res) => {
  const parsed = z.object({ avatarUrl: avatarUrlSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile photo URL.' });
    return;
  }
  try {
    const profile = store.updateTenantAvatar(req.auth!.sub, parsed.data.avatarUrl ?? null);
    res.json({ profile });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/tenant/email', requireTenant, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      email: z.string().trim().email('Enter a valid, unused email address.'),
      currentPassword: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid, unused email address.' });
    return;
  }
  try {
    const profile = store.updateTenantEmail(req.auth!.sub, parsed.data.email, parsed.data.currentPassword);
    const token = signSessionToken(profile, store.getTokenVersion(profile.id));
    setSessionCookie(res, 'user', token);
    res.json({ profile, token });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.put('/api/tenant/profile', requireTenant, (req: AuthenticatedRequest, res) => {
  const parsed = onboardingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data.' });
    return;
  }
  try {
    const result = store.upsertTenantOnboarding(req.auth!.sub, parsed.data);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/tenant/overview', requireTenant, (req: AuthenticatedRequest, res) => {
  store.runAuto30DayBillingSweep();
  const profile = store.getProfileById(req.auth!.sub);
  const email = profile?.email || req.auth!.email;
  const inquiries = store.listInquiriesByEmail(email);
  const announcements = store.listAnnouncements(true);
  const applications = store.listApplications(req.auth!.sub);
  const settings = store.getSettings();
  const paymentMethods = store.listPaymentMethods(true);
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.json({
      onboarded: false,
      profile: profile ? sanitizePublicProfile(profile) : null,
      tenant: null,
      creditBalance: 0,
      creditLedger: [],
      settings,
      paymentMethods,
      applications,
      leases: [],
      moveOutRequests: [],
      invoices: [],
      payments: [],
      paymentProofs: [],
      tickets: [],
      inquiries,
      announcements,
      notifications: [],
    });
    return;
  }
  res.json({
    onboarded: true,
    profile: profile ? sanitizePublicProfile(profile) : null,
    tenant,
    creditBalance: store.getTenantCreditBalance(tenant.id),
    creditLedger: store.listTenantCreditLedger(tenant.id),
    settings,
    paymentMethods,
    applications,
    leases: store.listLeases(tenant.id),
    moveOutRequests: store.listMoveOutRequests(tenant.id),
    invoices: store.listInvoices(tenant.id),
    payments: store.listPayments(tenant.id),
    paymentProofs: store.listPaymentProofs(tenant.id, req.auth!.sub),
    tickets: store.listTickets(tenant.id),
    inquiries,
    announcements,
    notifications: store.listTenantNotifications(tenant.id),
  });
});

app.post('/api/tenant/notifications/read-all', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (tenant) {
    store.markAllTenantNotificationsRead(tenant.id);
  }
  res.json({ ok: true });
});

app.get('/api/tenant/invoices/:id', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(403).json({ error: 'Not authorized.' });
    return;
  }
  const invoice = store.getInvoiceByIdForTenant(String(req.params.id), tenant.id);
  if (!invoice) {
    res.status(403).json({ error: 'Not authorized to access this bill.' });
    return;
  }
  res.json({ invoice });
});

// Room Applications (User & Shared Read)
app.get('/api/applications', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.auth!.role === 'admin') {
    res.json({ applications: store.listApplications() });
    return;
  }
  res.json({ applications: store.listApplications(req.auth!.sub) });
});

app.post('/api/applications', requireTenant, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      propertyId: z.string().uuid('Choose a valid listing.').nullable().optional(),
      roomId: z.string().uuid('Choose a valid room.').nullable().optional(),
      preferredMoveInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      notes: z.string().trim().max(500).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid application input.' });
    return;
  }
  try {
    const application = store.createApplication(req.auth!.sub, parsed.data.roomId || null, parsed.data);
    res.status(201).json({ application });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/applications/:id/cancel', requireTenant, (req: AuthenticatedRequest, res) => {
  try {
    const application = store.cancelApplication(String(req.params.id), req.auth!.sub);
    res.json({ application });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/tenant/move-out-requests', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'No active dormitory profile found for your account.' });
    return;
  }
  const parsed = z
    .object({
      leaseId: z.string().uuid(),
      plannedMoveOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid move-out date is required.'),
      reason: z.string().trim().min(3, 'Please provide a brief reason for leaving.').max(500),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out request details.' });
    return;
  }
  try {
    const request = store.createMoveOutRequest({
      tenantId: tenant.id,
      ...parsed.data,
    });
    res.status(201).json({ request });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/tenant/move-out-requests/:id', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'Tenant record not found.' });
    return;
  }
  try {
    store.cancelMoveOutRequestAsTenant(String(req.params.id), tenant.id);
    res.json({ cancelled: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/tenant/payment-proofs', requireTenant, async (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'You must have an assigned room stay before submitting payment reports.' });
    return;
  }
  const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  if (rawBody.status !== undefined && rawBody.status !== 'pending') {
    res.status(403).json({ error: 'Payment verification status can only be set by administration.' });
    return;
  }
  if (rawBody.tenantId !== undefined && rawBody.tenantId !== tenant.id) {
    res.status(403).json({ error: 'Cannot submit payment proof for another boarder.' });
    return;
  }
  const parsed = z
    .object({
      invoiceId: z.union([z.string().uuid(), z.literal('advance'), z.literal('auto')]).nullable().optional(),
      amount: z.coerce.number().positive('Payment amount must be greater than zero.'),
      method: z.enum(['cash', 'gcash', 'maya', 'bank_transfer', 'other']),
      referenceNo: z.string().trim().max(80).nullable().optional(),
      paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Select a valid payment date.').nullable().optional(),
      proofImageUrl: z
        .string()
        .trim()
        .refine(
          (val) => {
            const clean = val.split('?')[0];
            return (
              clean.startsWith('/api/files/proofs/') ||
              clean.startsWith('/uploads/proofs/') ||
              val.startsWith('https://')
            );
          },
          'Invalid proof image URL.'
        )
        .nullable()
        .optional(),
      notes: z.string().trim().max(300).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please check your payment report details.' });
    return;
  }
  try {
    const cleanProofUrl = parsed.data.proofImageUrl ? parsed.data.proofImageUrl.split('?')[0] : null;
    const ocr = cleanProofUrl ? await getCachedOrScanProof(cleanProofUrl, PROOFS_UPLOAD_DIR) : null;
    const proof = store.submitPaymentProof({
      tenantId: tenant.id,
      ...parsed.data,
      ocr,
    });
    res.status(201).json({
      proof: {
        ...proof,
        proofImageUrl: signProofAccessPath(proof.proofImageUrl, req.auth!.sub, 300),
      },
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

const tenantTicketCreateSchema = z.object({
  roomId: z.string().uuid(),
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().min(5).max(1500),
  category: z.enum(['plumbing', 'electrical', 'furniture', 'internet', 'cleaning', 'other']),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  photoUrl: z
    .string()
    .trim()
    .refine(
      (val) => val.startsWith('/uploads/repairs/') || val.startsWith('http://') || val.startsWith('https://'),
      'Invalid repair photo URL'
    )
    .nullable()
    .optional(),
});

app.post('/api/tenant/tickets', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'Please complete tenant onboarding first.' });
    return;
  }
  const parsed = tenantTicketCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid ticket details.' });
    return;
  }
  try {
    const ticket = store.createTicket({
      tenantId: tenant.id,
      ...parsed.data,
    });
    res.status(201).json({ ticket });
  } catch (err) {
    res.status(403).json({ error: (err as Error).message });
  }
});

const tenantTicketUpdateSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  description: z.string().trim().min(5).max(1500).optional(),
  category: z.enum(['plumbing', 'electrical', 'furniture', 'internet', 'cleaning', 'other']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  photoUrl: z
    .string()
    .trim()
    .refine(
      (val) => val.startsWith('/uploads/repairs/') || val.startsWith('http://') || val.startsWith('https://'),
      'Invalid repair photo URL'
    )
    .nullable()
    .optional(),
});

app.patch('/api/tenant/tickets/:id', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'Tenant record not found.' });
    return;
  }
  const parsed = tenantTicketUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid ticket update.' });
    return;
  }
  try {
    const ticket = store.updateTicketAsTenant(String(req.params.id), tenant.id, parsed.data);
    res.json({ ticket });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/tenant/tickets/:id', requireTenant, (req: AuthenticatedRequest, res) => {
  const tenant = store.getTenantByProfileId(req.auth!.sub);
  if (!tenant) {
    res.status(400).json({ error: 'Tenant record not found.' });
    return;
  }
  try {
    store.deleteTicket(String(req.params.id), 'user', tenant.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/tenant/inquiries/:id', requireTenant, (req: AuthenticatedRequest, res) => {
  const profile = store.getProfileById(req.auth!.sub);
  const email = profile?.email || req.auth!.email;
  try {
    store.cancelInquiryAsTenant(String(req.params.id), email);
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// =========================================================================
// 4. ADMIN CONSOLE PROTECTED ROUTES & REALTIME SSE STREAM
// =========================================================================

app.get('/api/admin/notifications/stream', requireAdmin, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  const unsubscribe = subscribeNotifications((event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  });

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

app.get('/api/admin/dashboard', requireAdmin, (_req, res) => {
  store.runAuto30DayBillingSweep();
  res.json({
    kpis: store.getDashboardKpis(),
    notifications: store.listNotifications(),
    recentInquiries: store.listInquiries().slice(0, 8),
    supabase: getSupabaseStatus(),
    smtpConfigured: isSmtpConfigured(),
  });
});

app.get('/api/admin/settings', requireAdmin, (_req, res) => {
  res.json({ settings: store.getSettings() });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      businessName: z.string().trim().min(2, 'Business name is required.').max(120).optional(),
      address: z.string().trim().min(5, 'Address is required.').max(240).optional(),
      contactNumber: z.string().trim().min(6, 'Contact number is required.').max(40).optional(),
      email: z.string().trim().email('Valid business email is required.').optional(),
      paymentInstructions: z.string().trim().min(5, 'Payment instructions are required.').max(1500).optional(),
      dueDay: z.coerce.number().int().min(1).max(28).optional(),
      houseRules: z.string().trim().min(5, 'House rules cannot be empty.').max(4000).optional(),
      heroPhotoUrl: z.string().trim().max(500).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings data.' });
    return;
  }
  const previousHeroUrl = (store.getSettings().heroPhotoUrl || '').trim().split('?')[0];
  const settings = store.updateSettings(parsed.data);
  const nextHeroUrl = (settings.heroPhotoUrl || '').trim().split('?')[0];
  if (
    previousHeroUrl &&
    previousHeroUrl !== nextHeroUrl &&
    previousHeroUrl.startsWith('/uploads/rooms/') &&
    !store.isRoomImageReferenced(previousHeroUrl)
  ) {
    const fileName = previousHeroUrl.slice('/uploads/rooms/'.length);
    if (/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i.test(fileName)) {
      const targetPath = path.resolve(ROOMS_UPLOAD_DIR, fileName);
      if (targetPath.startsWith(ROOMS_UPLOAD_DIR + path.sep) && fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
  res.json({ settings });
});

app.get('/api/admin/applications', requireAdmin, (_req, res) => {
  res.json({ applications: store.listApplications() });
});

app.post('/api/admin/applications/:id/approve', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      moveInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Move-in date is required.'),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Move-in date is required.' });
    return;
  }
  try {
    const result = store.approveApplication(String(req.params.id), req.auth!.sub, parsed.data);
    res.json(result);
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/applications/:id/reject', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      reason: z.string().trim().min(2, 'Please enter a reason before rejecting.').max(500),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please enter a reason before rejecting.' });
    return;
  }
  try {
    const application = store.rejectApplication(String(req.params.id), req.auth!.sub, parsed.data.reason);
    res.json({ application });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/notifications/:id/read', requireAdmin, (req, res) => {
  store.markNotificationRead(String(req.params.id));
  res.json({ ok: true });
});

app.post('/api/admin/notifications/read-all', requireAdmin, (_req, res) => {
  store.markAllNotificationsRead();
  res.json({ ok: true });
});

app.get('/api/admin/email-outbox', requireAdmin, (_req, res) => {
  res.json({ outbox: store.listEmailOutbox() });
});

// Dormitelles CRUD
app.get('/api/admin/dormitelles', requireAdmin, (_req, res) => {
  res.json({ dormitelles: store.listDormitelles(true) });
});

const dormitelleSchema = z.object({
  name: z.string().trim().min(2, 'Listing name is required.').max(120),
  address: z.string().trim().min(3, 'Address is required.').max(240),
  listingType: z.enum(['dormitory', 'unit']).optional(),
  propertyCategory: z.enum(['studio_type', 'boarding_house']).optional(),
  rateBasis: z.enum(['per_room', 'per_head']).optional(),
  defaultMonthlyRate: z.coerce.number().min(0).nullable().optional(),
  defaultCapacity: z.coerce.number().int().min(0).max(50).nullable().optional(),
  defaultSecurityDeposit: z.coerce.number().min(0).nullable().optional(),
  description: z.string().trim().max(2000).optional().default(''),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  photoUrl: z
    .string()
    .trim()
    .refine(
      (val) => !val || val.startsWith('/') || val.startsWith('http://') || val.startsWith('https://'),
      'Cover photo URL must start with /, http://, or https://'
    )
    .nullable()
    .optional(),
  status: z.enum(['active', 'archived']).optional(),
});

app.post('/api/admin/dormitelles', requireAdmin, (req, res) => {
  const parsed = dormitelleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid listing details.' });
    return;
  }
  try {
    const dormitelle = store.createDormitelle(parsed.data);
    res.status(201).json({ dormitelle });
  } catch (err) {
    const msg = (err as Error).message;
    res.status(msg.includes('already exists') ? 409 : 400).json({ error: msg });
  }
});

app.patch('/api/admin/dormitelles/:id', requireAdmin, (req, res) => {
  const parsed = dormitelleSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Dormitelle update.' });
    return;
  }
  try {
    const dormitelle = store.updateDormitelle(String(req.params.id), parsed.data);
    res.json({ dormitelle });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/dormitelles/:id', requireAdmin, (req, res) => {
  try {
    store.deleteDormitelle(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

// Rooms CRUD
app.get('/api/admin/rooms', requireAdmin, (_req, res) => {
  res.json({ rooms: store.listRooms(true) });
});

const roomSchema = z.object({
  roomNumber: z.string().trim().min(1).max(32),
  title: z.string().trim().min(2).max(140),
  dormitelleId: z.string().uuid().nullable().optional(),
  buildingName: z.string().trim().max(120).nullable().optional(),
  propertyCategory: z.enum(['studio_type', 'boarding_house']),
  floor: z.coerce.number().int().min(0).max(99),
  roomType: z.enum(['single', 'double', 'quad', 'bedspace']),
  capacity: z.coerce.number().int().min(1).max(20),
  monthlyRate: z.coerce.number().positive(),
  ratePerHead: z.coerce.number().positive().optional(),
  rateBasis: z.enum(['per_room', 'per_head']).optional(),
  securityDeposit: z.coerce.number().min(0),
  status: z.enum(['operational', 'maintenance', 'closed']),
  isActive: z.boolean().optional(),
  address: z.string().trim().min(3).max(240),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  photoUrl: z
    .string()
    .trim()
    .refine(
      (val) => !val || val.startsWith('/') || val.startsWith('http://') || val.startsWith('https://'),
      'Room photo URL must start with /, http://, or https://'
    )
    .nullable()
    .optional(),
  description: z.string().trim().max(2000).optional().default(''),
  manualOccupants: z.coerce.number().int().min(0).max(20).optional(),
  utilityAssignments: z
    .array(
      z.object({
        utilityId: z.string().uuid(),
        isIncluded: z.boolean(),
        extraFee: z.coerce.number().min(0),
      })
    )
    .optional(),
});

app.post('/api/admin/rooms', requireAdmin, (req, res) => {
  const parsed = roomSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room details.' });
    return;
  }
  try {
    const room = store.createRoom(parsed.data);
    res.status(201).json({ room });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/rooms/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = roomSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room update.' });
    return;
  }
  try {
    const room = store.updateRoom(String(req.params.id), parsed.data, req.auth!.sub);
    res.json({ room });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/rooms/:id', requireAdmin, (req, res) => {
  try {
    store.deleteRoom(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

// Utilities & room_utilities M:N junction
app.get('/api/admin/utilities', requireAdmin, (_req, res) => {
  res.json({ utilities: store.listUtilities() });
});

app.post('/api/admin/utilities', requireAdmin, (req, res) => {
  const parsed = z
    .object({ name: z.string().trim().min(2).max(80), description: z.string().trim().max(240).optional() })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid utility.' });
    return;
  }
  try {
    const utility = store.createUtility(parsed.data.name, parsed.data.description);
    res.status(201).json({ utility });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/utilities/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      description: z.string().trim().max(240).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid utility update.' });
    return;
  }
  try {
    const utility = store.updateUtility(String(req.params.id), parsed.data);
    res.json({ utility });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/utilities/:id', requireAdmin, (req, res) => {
  try {
    store.deleteUtility(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/rooms/:roomId/utilities/by-name', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2, 'Type at least 2 characters for what is included').max(80),
      isIncluded: z.boolean(),
      extraFee: z.coerce.number().min(0),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room inclusion details.' });
    return;
  }
  try {
    const result = store.setRoomUtilityByName(
      String(req.params.roomId),
      parsed.data.name,
      parsed.data.isIncluded,
      parsed.data.extraFee
    );
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.put('/api/admin/rooms/:roomId/utilities/:utilityId', requireAdmin, (req, res) => {
  const parsed = z
    .object({ isIncluded: z.boolean(), extraFee: z.coerce.number().min(0) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid utility assignment.' });
    return;
  }
  try {
    const link = store.setRoomUtility(
      String(req.params.roomId),
      String(req.params.utilityId),
      parsed.data.isIncluded,
      parsed.data.extraFee
    );
    res.json({ link });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/rooms/:roomId/utilities/:utilityId', requireAdmin, (req, res) => {
  store.removeRoomUtility(String(req.params.roomId), String(req.params.utilityId));
  res.json({ deleted: true });
});

// Inquiries & Reservations CRUD
app.get('/api/admin/inquiries', requireAdmin, (_req, res) => {
  res.json({ inquiries: store.listInquiries() });
});

app.patch('/api/admin/inquiries/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      inquiryType: z.enum(['appointment', 'reservation', 'service_inquiry']).optional(),
      roomId: z.string().uuid().nullable().optional(),
      fullName: z.string().trim().min(2).max(120).optional(),
      email: z.string().trim().email().optional(),
      phone: z.string().trim().min(4).max(40).optional(),
      preferredDate: z.string().trim().nullable().optional(),
      preferredTime: z.string().trim().nullable().optional(),
      serviceTopic: z.string().trim().max(120).nullable().optional(),
      message: z.string().trim().min(2).max(2000).optional(),
      status: z.enum(['pending', 'confirmed', 'completed', 'declined']).optional(),
      adminNotes: z.string().trim().max(1000).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid inquiry update.' });
    return;
  }
  try {
    const inquiry = store.updateInquiryAsAdmin(String(req.params.id), parsed.data);
    res.json({ inquiry });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/inquiries/:id', requireAdmin, (req, res) => {
  store.deleteInquiry(String(req.params.id));
  res.json({ deleted: true });
});

// Tenants & Leases
app.get('/api/admin/tenants', requireAdmin, (_req, res) => {
  res.json({ tenants: store.listTenants() });
});

const adminTenantSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(60),
  lastName: z.string().trim().min(1, 'Last name is required').max(60),
  fullName: z.string().trim().max(120).optional(),
  email: z.string().trim().email('Valid email is required').optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional(),
  schoolOrWorkplace: z.string().trim().max(160).optional(),
  emergencyContactName: z.string().trim().max(120).optional().or(z.literal('')),
  emergencyContactPhone: z.string().trim().max(40).optional().or(z.literal('')),
  password: z.string().min(8).max(128).optional().or(z.literal('')),
  roomId: z.string().uuid().optional().or(z.literal('')),
  moveInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  monthlyRent: z.coerce.number().positive().optional(),
});

app.post('/api/admin/tenants', requireAdmin, (req, res) => {
  const parsed = adminTenantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant details.' });
    return;
  }
  try {
    const tenant = store.createTenantAsAdmin({
      ...parsed.data,
      email: parsed.data.email || undefined,
      password: parsed.data.password || undefined,
      roomId: parsed.data.roomId || undefined,
      moveInDate: parsed.data.moveInDate || undefined,
    });
    res.status(201).json({ tenant });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/tenants/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      firstName: z.string().trim().min(1).max(60).optional(),
      lastName: z.string().trim().min(1).max(60).optional(),
      fullName: z.string().trim().min(2).max(120).optional(),
      email: z.string().trim().email().optional().or(z.literal('')),
      phone: z.string().trim().max(40).nullable().optional(),
      schoolOrWorkplace: z.string().trim().max(160).nullable().optional(),
      emergencyContactName: z.string().trim().max(120).optional(),
      emergencyContactPhone: z.string().trim().max(40).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant update.' });
    return;
  }
  try {
    const tenant = store.updateTenantAsAdmin(String(req.params.id), parsed.data);
    res.json({ tenant });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/tenants/:id/status', requireAdmin, (req, res) => {
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Account status is required.' });
    return;
  }
  try {
    const tenant = store.setTenantAccountActive(String(req.params.id), parsed.data.isActive);
    res.json({ tenant });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/tenants/:id/reset-password', requireAdmin, (req, res) => {
  const parsed = z
    .object({ newPassword: z.string().min(8, 'Password must be at least 8 characters').max(128) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid new password.' });
    return;
  }
  try {
    store.resetTenantPasswordAsAdmin(String(req.params.id), parsed.data.newPassword);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/tenants/:id/regenerate-code', requireAdmin, (req, res) => {
  try {
    const tenant = store.regenerateTenantPreRegCode(String(req.params.id));
    res.json({ tenant });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/tenants/:id/move-out', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      moveOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid move-out date.' });
    return;
  }
  try {
    const result = store.moveOutTenantAsAdmin(String(req.params.id), req.auth!.sub, parsed.data.moveOutDate);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/tenants/:id/refund-credit', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      amount: z.coerce.number().positive('Refund amount must be greater than zero.'),
      notes: z.string().trim().min(2, 'Please provide a brief refund reason or notes.').max(300),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid refund details.' });
    return;
  }
  try {
    const result = store.refundTenantCredit(
      String(req.params.id),
      parsed.data.amount,
      req.auth!.sub,
      parsed.data.notes
    );
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/tenants/:id', requireAdmin, (req, res) => {
  try {
    store.deleteTenantAsAdmin(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.get('/api/admin/leases', requireAdmin, (_req, res) => {
  store.runAuto30DayBillingSweep();
  res.json({
    leases: store.listLeases(),
    moveOutRequests: store.listMoveOutRequests(),
  });
});

app.get('/api/admin/move-out-requests', requireAdmin, (_req, res) => {
  res.json({ moveOutRequests: store.listMoveOutRequests() });
});

app.post('/api/admin/move-out-requests/:id/review', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      decision: z.enum(['confirmed', 'declined']),
      adminNotes: z.string().trim().max(400).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out review decision.' });
    return;
  }
  try {
    const result = store.reviewMoveOutRequestAsAdmin(String(req.params.id), parsed.data.decision, {
      adminNotes: parsed.data.adminNotes,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

const leaseCreateSchema = z.object({
  tenantId: z.string().uuid(),
  roomId: z.string().uuid(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  monthlyRent: z.coerce.number().positive(),
  securityDeposit: z.coerce.number().min(0),
  status: z.enum(['pending', 'active', 'ended', 'cancelled']),
});

app.post('/api/admin/leases', requireAdmin, (req, res) => {
  const parsed = leaseCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid lease data.' });
    return;
  }
  try {
    const lease = store.createLease(parsed.data);
    res.status(201).json({ lease });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/leases/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      roomId: z.string().uuid().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      monthlyRent: z.coerce.number().positive().optional(),
      securityDeposit: z.coerce.number().min(0).optional(),
      status: z.enum(['pending', 'active', 'ended', 'cancelled']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid lease update.' });
    return;
  }
  try {
    const lease = store.updateLeaseAsAdmin(String(req.params.id), parsed.data);
    res.json({ lease });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/leases/:id', requireAdmin, (req, res) => {
  try {
    store.deleteLease(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

// Invoices, Occupancies, Rent Runs, Electricity Split, Payments & Audit Logs
app.get('/api/admin/occupancies', requireAdmin, (req, res) => {
  const activeOnly = req.query.activeOnly === 'true';
  res.json({ occupancies: store.listOccupancies(activeOnly) });
});

app.get('/api/admin/invoices', requireAdmin, (req: AuthenticatedRequest, res) => {
  store.runScheduledMonthlyRentJobIfDue();
  store.runAuto30DayBillingSweep();
  res.json({
    invoices: store.listInvoices(),
    payments: store.listPayments(),
    paymentProofs: store.listPaymentProofs(undefined, req.auth!.sub),
    paymentMethods: store.listPaymentMethods(false),
    auditLogs: store.listAuditLogs(),
    occupancies: store.listOccupancies(),
    electricityPeriods: store.listElectricityPeriods(),
    rentRunLogs: store.listRentRunLogs(),
    creditLedger: store.listTenantCreditLedger(),
  });
});

app.get('/api/admin/payment-methods', requireAdmin, (_req, res) => {
  res.json({ paymentMethods: store.listPaymentMethods(false) });
});

app.patch('/api/admin/payment-methods/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(60).optional(),
      accountName: z.string().trim().min(2).max(120).optional(),
      accountNumber: z.string().trim().min(2).max(80).optional(),
      qrImageUrl: z
        .string()
        .trim()
        .refine(
          (val) => !val || val.startsWith('/uploads/qr/') || val.startsWith('https://'),
          'Invalid QR image URL.'
        )
        .nullable()
        .optional(),
      instructions: z.string().trim().min(3).max(2000).optional(),
      isActive: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment method update.' });
    return;
  }
  try {
    const paymentMethod = store.updatePaymentMethod(String(req.params.id), parsed.data, req.auth!.sub);
    res.json({ paymentMethod });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
  res.json({ auditLogs: store.listAuditLogs() });
});

app.post('/api/admin/payment-proofs/:id/approve', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      amount: z.coerce.number().positive().optional(),
      adminNotes: z.string().trim().max(300).nullable().optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid confirmation details.' });
    return;
  }
  try {
    const result = store.reviewPaymentProof(String(req.params.id), 'approved', req.auth!.sub, parsed.data);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/payment-proofs/:id/reject', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      adminNotes: z.string().trim().min(2, 'Please enter a reason before rejecting.').max(300),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please enter a reason before rejecting.' });
    return;
  }
  try {
    const result = store.reviewPaymentProof(String(req.params.id), 'rejected', req.auth!.sub, parsed.data);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/invoices/check-cycles', requireAdmin, (_req, res) => {
  const result = store.runAuto30DayBillingSweep();
  res.json({ createdCount: result.createdCount });
});

app.post('/api/admin/invoices/generate', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      month: z.string().regex(/^\d{4}-\d{2}/),
      tenantId: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Billing period (YYYY-MM) is required.' });
    return;
  }
  try {
    const result = store.generateMonthlyRentBills(parsed.data.month, {
      triggeredBy: 'manual',
      actorId: req.auth!.sub,
      tenantId: parsed.data.tenantId,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/invoices/generate-rent', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      period: z.string().regex(/^\d{4}-\d{2}$/, 'Billing period must be YYYY-MM.').optional(),
      tenantId: z.string().optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid billing period format.' });
    return;
  }
  try {
    const result = store.generateMonthlyRentBills(parsed.data.period, {
      triggeredBy: 'manual',
      actorId: req.auth!.sub,
      tenantId: parsed.data.tenantId,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/admin/rent-runs', requireAdmin, (_req, res) => {
  res.json({ rentRunLogs: store.listRentRunLogs() });
});

const electricitySplitInputSchema = z.object({
  roomId: z.string().uuid('Select a valid room.'),
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM.'),
  inputMode: z.enum(['total', 'meter']),
  splitMode: z.enum(['equal', 'prorated']).optional().default('equal'),
  totalAmount: z.coerce.number().optional(),
  prevReading: z.coerce.number().nullable().optional(),
  currReading: z.coerce.number().nullable().optional(),
  ratePerKwh: z.coerce.number().nullable().optional(),
});

app.get('/api/admin/electricity-periods', requireAdmin, (req, res) => {
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : undefined;
  res.json({ electricityPeriods: store.listElectricityPeriods(roomId) });
});

app.post('/api/admin/electricity-periods/preview', requireAdmin, (req, res) => {
  const parsed = electricitySplitInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid electricity input.' });
    return;
  }
  try {
    const preview = store.previewElectricitySplit(parsed.data);
    res.json({ preview });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/electricity-periods/publish', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = electricitySplitInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid electricity input.' });
    return;
  }
  try {
    const result = store.publishElectricitySplit(parsed.data, req.auth!.sub);
    res.status(201).json(result);
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.get('/api/admin/integrity-check', requireAdmin, (_req, res) => {
  res.json({ report: store.runDataIntegrityCheck() });
});

app.get('/api/admin/2fa/status', requireAdmin, (_req, res) => {
  res.json({ twoFactor: store.getAdminTwoFactorStatus() });
});

app.post('/api/admin/2fa/setup', requireAdmin, (_req, res) => {
  res.json({ setup: store.beginAdminTwoFactorSetup() });
});

app.post('/api/admin/2fa/enable', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter a valid 6-digit code.') }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid 6-digit code.' });
    return;
  }
  try {
    const twoFactor = store.enableAdminTwoFactor(parsed.data.code, req.auth!.sub);
    res.json({ twoFactor });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/2fa/disable', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter your 6-digit code.') }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter your 6-digit code.' });
    return;
  }
  try {
    const twoFactor = store.disableAdminTwoFactor(parsed.data.code, req.auth!.sub);
    res.json({ twoFactor });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/invoices', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      leaseId: z.string().uuid(),
      billingMonth: z.string().min(7),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      amountDue: z.coerce.number().positive(),
      type: z.enum(['rent', 'electricity', 'other']).optional(),
      rentAmount: z.coerce.number().min(0).optional(),
      waterAmount: z.coerce.number().min(0).optional(),
      electricityAmount: z.coerce.number().min(0).optional(),
      otherAmount: z.coerce.number().min(0).optional(),
      notes: z.string().trim().max(500).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bill details.' });
    return;
  }
  try {
    const invoice = store.createCustomInvoice(parsed.data, req.auth!.sub);
    res.status(201).json({ invoice });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/invoices/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      amountDue: z.coerce.number().positive().optional(),
      rentAmount: z.coerce.number().min(0).optional(),
      waterAmount: z.coerce.number().min(0).optional(),
      electricityAmount: z.coerce.number().min(0).optional(),
      otherAmount: z.coerce.number().min(0).optional(),
      notes: z.string().trim().max(500).nullable().optional(),
      status: z.enum(['issued', 'void']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bill update.' });
    return;
  }
  try {
    const invoice = store.updateInvoiceAsAdmin(String(req.params.id), parsed.data, req.auth!.sub);
    res.json({ invoice });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/invoices/:id', requireAdmin, (_req, res) => {
  res.status(405).json({ error: 'Bills cannot be deleted. Void an unpaid bill instead.' });
});

app.post('/api/admin/invoices/:id/void', requireAdmin, (req: AuthenticatedRequest, res) => {
  try {
    const invoice = store.voidInvoice(String(req.params.id), req.auth!.sub);
    res.json({ invoice });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/payments/cash', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      tenantId: z.string().uuid('Select a boarder.'),
      invoiceId: z.string().uuid().nullable().optional(),
      amount: z.coerce.number().positive('Payment amount must be greater than ₱0.'),
      paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      notes: z.string().trim().max(300).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid cash payment entry.' });
    return;
  }
  try {
    const result = store.recordTenantCashPayment({
      ...parsed.data,
      recordedBy: req.auth!.sub,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/payments', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      invoiceId: z.string().uuid(),
      amount: z.coerce.number().positive(),
      method: z.enum(['cash', 'gcash', 'maya', 'bank_transfer', 'other']),
      referenceNo: z.string().trim().max(80).optional(),
      paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      notes: z.string().trim().max(300).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment entry.' });
    return;
  }
  try {
    const payment = store.recordPayment({
      ...parsed.data,
      recordedBy: req.auth!.sub,
    });
    res.status(201).json({ payment });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/admin/payments/:id/void', requireAdmin, (req: AuthenticatedRequest, res) => {
  const parsed = z
    .object({
      reason: z.string().trim().min(2, 'Enter a reason before voiding this payment.').max(300),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a void reason.' });
    return;
  }
  try {
    const payment = store.voidPaymentAsAdmin(String(req.params.id), req.auth!.sub, parsed.data.reason);
    res.json({ payment });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/payments/:id', requireAdmin, (_req, res) => {
  res.status(405).json({ error: 'Recorded payments cannot be edited. Void with a reason instead.' });
});

app.delete('/api/admin/payments/:id', requireAdmin, (_req, res) => {
  res.status(405).json({ error: 'Payment records cannot be deleted. Use Void payment instead.' });
});

// Maintenance Tickets Queue
app.get('/api/admin/tickets', requireAdmin, (_req, res) => {
  res.json({ tickets: store.listTickets() });
});

app.post('/api/admin/tickets', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      tenantId: z.string().uuid(),
      roomId: z.string().uuid(),
      title: z.string().trim().min(3).max(140),
      description: z.string().trim().min(5).max(1500),
      category: z.enum(['plumbing', 'electrical', 'furniture', 'internet', 'cleaning', 'other']),
      priority: z.enum(['low', 'medium', 'high', 'urgent']),
      status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
      photoUrl: z
        .string()
        .trim()
        .refine(
          (val) => val.startsWith('/uploads/repairs/') || val.startsWith('http://') || val.startsWith('https://'),
          'Invalid repair photo URL'
        )
        .nullable()
        .optional(),
      adminNotes: z.string().trim().max(1000).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid repair request.' });
    return;
  }
  try {
    const ticket = store.createTicketAsAdmin(parsed.data);
    res.status(201).json({ ticket });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/tickets/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      roomId: z.string().uuid().optional(),
      title: z.string().trim().min(3).max(140).optional(),
      description: z.string().trim().min(5).max(1500).optional(),
      category: z.enum(['plumbing', 'electrical', 'furniture', 'internet', 'cleaning', 'other']).optional(),
      status: z.enum(['open', 'in_progress', 'resolved', 'cancelled', 'closed']).optional(),
      photoUrl: z
        .string()
        .trim()
        .refine(
          (val) => val.startsWith('/uploads/repairs/') || val.startsWith('http://') || val.startsWith('https://'),
          'Invalid repair photo URL'
        )
        .nullable()
        .optional(),
      adminNotes: z.string().trim().max(1000).nullable().optional(),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid ticket update.' });
    return;
  }
  try {
    const ticket = store.updateTicketAsAdmin(String(req.params.id), parsed.data);
    res.json({ ticket });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/tickets/:id', requireAdmin, (req, res) => {
  try {
    store.deleteTicket(String(req.params.id), 'admin');
    res.json({ deleted: true });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

// Announcements CRUD
app.get('/api/admin/announcements', requireAdmin, (_req, res) => {
  res.json({ announcements: store.listAnnouncements(true) });
});

app.post('/api/admin/announcements', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      title: z.string().trim().min(3, 'Title is required').max(140),
      body: z.string().trim().min(5, 'Notice content is required').max(2000),
      category: z.enum(['general', 'billing', 'maintenance', 'rules']),
      audience: z.enum(['public', 'tenants']).optional(),
      isPinned: z.boolean().optional(),
      photoUrl: z
        .string()
        .trim()
        .refine(
          (val) => !val || val.startsWith('/') || val.startsWith('http://') || val.startsWith('https://'),
          'Announcement photo URL must start with /, http://, or https://'
        )
        .nullable()
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid announcement.' });
    return;
  }
  const announcement = store.createAnnouncement(parsed.data);
  res.status(201).json({ announcement });
});

app.patch('/api/admin/announcements/:id', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      title: z.string().trim().min(3).max(140).optional(),
      body: z.string().trim().min(5).max(2000).optional(),
      category: z.enum(['general', 'billing', 'maintenance', 'rules']).optional(),
      audience: z.enum(['public', 'tenants']).optional(),
      isPinned: z.boolean().optional(),
      photoUrl: z
        .string()
        .trim()
        .refine(
          (val) => !val || val.startsWith('/') || val.startsWith('http://') || val.startsWith('https://'),
          'Announcement photo URL must start with /, http://, or https://'
        )
        .nullable()
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid announcement update.' });
    return;
  }
  try {
    const announcement = store.updateAnnouncement(String(req.params.id), parsed.data);
    res.json({ announcement });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/announcements/:id', requireAdmin, (req, res) => {
  store.deleteAnnouncement(String(req.params.id));
  res.json({ deleted: true });
});

app.get('/api/admin/reports', requireAdmin, (req, res) => {
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : null;
  res.json({ reports: store.getReports(from, to) });
});

app.get('/api/admin/backup', requireAdmin, (_req, res) => {
  const snapshot = store.exportBackupSnapshot();
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="residence-backup-${stamp}.json"`);
  res.send(JSON.stringify(snapshot, null, 2));
});

app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

// =========================================================================
// 5. VITE MIDDLEWARE (DEV) OR STATIC DIST SERVING (PROD)
// =========================================================================

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  setInterval(() => {
    store.runScheduledMonthlyRentJobIfDue();
    store.runAuto30DayBillingSweep();
  }, 60 * 60 * 1000);

  app.listen(port, '0.0.0.0', () => {
    console.log(`${getAppName()} full-stack server running on http://0.0.0.0:${port}`);
  });
}

if (!IS_VERCEL) {
  void startServer();
}

export { app };
export default app;
