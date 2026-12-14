import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getAuthRedirectUrl, loadPublicAppConfig } from './config';

const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {});

const buildTimeSupabaseUrl = (
  env.NEXT_PUBLIC_SUPABASE_URL ||
  env.VITE_SUPABASE_URL ||
  ''
).trim();

const buildTimeSupabaseAnonKey = (
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

let runtimeSupabaseUrl = buildTimeSupabaseUrl;
let runtimeSupabaseAnonKey = buildTimeSupabaseAnonKey;
let cachedClient: SupabaseClient | null = null;
let runtimeInitPromise: Promise<SupabaseClient | null> | null = null;

export interface PendingGoogleOAuthContext {
  mode: 'login' | 'register';
  intent?: 'admin' | 'tenant';
  acceptedAgreement?: boolean;
  registrationType?: 'new' | 'pre_registered';
  preRegCode?: string;
  returnTo: string;
  createdAt: number;
}

const PENDING_OAUTH_STORAGE_KEY = 'res_supabase_oauth_pending';
const PENDING_OAUTH_TTL_MS = 15 * 60 * 1000;

function createSingletonClient(url: string, anonKey: string): SupabaseClient {
  if (!cachedClient) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: false,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }
  return cachedClient;
}

export function isSupabaseOAuthConfigured(): boolean {
  return Boolean(runtimeSupabaseUrl && runtimeSupabaseAnonKey);
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!runtimeSupabaseUrl || !runtimeSupabaseAnonKey) return null;
  return createSingletonClient(runtimeSupabaseUrl, runtimeSupabaseAnonKey);
}

export async function ensureSupabaseBrowserClient(): Promise<SupabaseClient | null> {
  void loadPublicAppConfig();
  const existing = getSupabaseBrowserClient();
  if (existing) return existing;
  if (typeof window === 'undefined') return null;

  if (!runtimeInitPromise) {
    runtimeInitPromise = (async () => {
      try {
        const res = await fetch('/api/auth/providers', { credentials: 'include' });
        if (!res.ok) return null;
        const data = (await res.json().catch(() => ({}))) as {
          supabaseUrl?: string | null;
          supabaseAnonKey?: string | null;
        };
        const url = typeof data.supabaseUrl === 'string' ? data.supabaseUrl.trim() : '';
        const anonKey =
          typeof data.supabaseAnonKey === 'string' ? data.supabaseAnonKey.trim() : '';
        if (url && anonKey) {
          runtimeSupabaseUrl = url;
          runtimeSupabaseAnonKey = anonKey;
          return createSingletonClient(url, anonKey);
        }
      } catch {
        // Ignore network errors here; caller handles null client cleanly
      }
      return null;
    })();
  }

  return runtimeInitPromise;
}

export function savePendingGoogleOAuthContext(
  context: Omit<PendingGoogleOAuthContext, 'createdAt'>
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PendingGoogleOAuthContext = {
      ...context,
      createdAt: Date.now(),
    };
    window.localStorage.setItem(PENDING_OAUTH_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function readPendingGoogleOAuthContext(): PendingGoogleOAuthContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_OAUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingGoogleOAuthContext>;
    if (
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > PENDING_OAUTH_TTL_MS
    ) {
      window.localStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
      return null;
    }
    return {
      mode: parsed.mode === 'register' ? 'register' : 'login',
      intent: parsed.intent === 'admin' ? 'admin' : parsed.intent === 'tenant' ? 'tenant' : undefined,
      acceptedAgreement: parsed.acceptedAgreement === true,
      registrationType:
        parsed.registrationType === 'pre_registered' ? 'pre_registered' : 'new',
      preRegCode: typeof parsed.preRegCode === 'string' ? parsed.preRegCode : undefined,
      returnTo:
        typeof parsed.returnTo === 'string' && parsed.returnTo.startsWith('/')
          ? parsed.returnTo
          : '/portal',
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

export function clearPendingGoogleOAuthContext(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function formatSupabaseAuthError(
  rawError: unknown,
  fallback = 'Could not complete authentication. Please try again.'
): string {
  const rawMessage =
    typeof rawError === 'string'
      ? rawError
      : rawError instanceof Error
      ? rawError.message
      : '';
  const msg = rawMessage.trim();
  const lower = msg.toLowerCase();

  if (!msg) return fallback;

  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid email or password') ||
    lower.includes('invalid_credentials')
  ) {
    return 'Incorrect email or password. Please check your credentials and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please check your email inbox and click the confirmation link before logging in.';
  }
  if (lower.includes('user already registered')) {
    return 'An account with this email already exists. Please log in instead.';
  }
  if (
    lower.includes('access_denied') ||
    lower.includes('user denied') ||
    lower.includes('cancelled') ||
    lower.includes('canceled')
  ) {
    return 'Google sign-in was cancelled. You can try again or log in with email.';
  }
  if (
    lower.includes('provider is not enabled') ||
    lower.includes('provider_not_enabled') ||
    lower.includes('unsupported provider')
  ) {
    return 'Google sign-in is not enabled in Supabase Authentication yet. Enable Google under Authentication -> Providers in Supabase, or log in with email.';
  }
  if (
    lower.includes('invalid_client') ||
    (lower.includes('oauth') && lower.includes('credentials'))
  ) {
    return 'Google OAuth credentials in Supabase appear invalid. Check the Client ID and Client Secret in your Supabase Google provider settings.';
  }
  if (
    lower.includes('code verifier') ||
    lower.includes('both auth code and code verifier') ||
    lower.includes('invalid grant') ||
    lower.includes('flow state')
  ) {
    return 'Your sign-in session expired or was already used. Please try signing in again.';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('timed out')
  ) {
    return 'Could not connect to the authentication server. Check your internet connection and try again.';
  }
  if (lower.includes('popup')) {
    return 'Browser blocked opening Google sign-in. Please allow redirects/popups and try again.';
  }
  return msg;
}

export async function checkSupabaseGoogleProviderEnabled(): Promise<{
  reachable: boolean;
  googleEnabled: boolean;
}> {
  const client = await ensureSupabaseBrowserClient();
  if (!client || !runtimeSupabaseUrl || !runtimeSupabaseAnonKey) {
    return { reachable: false, googleEnabled: false };
  }
  const baseUrl = runtimeSupabaseUrl.replace(/\/$/, '');
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 4500)
        : null;
    try {
      const resp = await fetch(`${baseUrl}/auth/v1/settings`, {
        headers: { apikey: runtimeSupabaseAnonKey },
        signal: controller?.signal,
      });
      if (!resp.ok) {
        return { reachable: false, googleEnabled: false };
      }
      const settings = (await resp.json().catch(() => ({}))) as {
        external?: { google?: boolean };
      };
      return {
        reachable: true,
        googleEnabled: Boolean(settings?.external?.google),
      };
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    }
  } catch {
    return { reachable: false, googleEnabled: false };
  }
}

export async function startSupabaseGoogleOAuth(
  context: Omit<PendingGoogleOAuthContext, 'createdAt'>
): Promise<{ redirected: boolean; externalUrl?: string }> {
  const appConfig = await loadPublicAppConfig();
  const supabase = await ensureSupabaseBrowserClient();
  const embedded = isEmbeddedIframe();

  if (!supabase) {
    if (appConfig.directGoogleEnabled) {
      const qs = new URLSearchParams({
        intent: context.intent === 'admin' ? 'admin' : 'tenant',
        mode: context.mode,
        returnTo: context.returnTo,
      });
      if (context.acceptedAgreement) qs.set('acceptedAgreement', 'true');
      if (context.registrationType) qs.set('registrationType', context.registrationType);
      if (context.preRegCode) qs.set('preRegCode', context.preRegCode);

      if (embedded) {
        return { redirected: false, externalUrl: `/api/auth/google?${qs.toString()}` };
      }

      window.location.assign(`/api/auth/google?${qs.toString()}`);
      return { redirected: true };
    }

    throw new Error(
      'Google sign-in is not configured yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET), or use the test account below.'
    );
  }

  const providerCheck = await checkSupabaseGoogleProviderEnabled();
  if (!providerCheck.reachable) {
    throw new Error(
      'Could not reach Supabase Authentication settings. Check your internet connection and Supabase configuration, or log in with email.'
    );
  }
  if (!providerCheck.googleEnabled) {
    throw new Error(
      'Google sign-in is not enabled in Supabase Authentication yet. In Supabase Dashboard, go to Authentication -> Providers -> Google, turn it ON, and save your Google Client ID & Client Secret.'
    );
  }

  if (embedded) {
    const qs = new URLSearchParams({
      startGoogle: '1',
      intent: context.intent === 'admin' ? 'admin' : 'tenant',
      mode: context.mode,
      returnTo: context.returnTo,
    });
    if (context.acceptedAgreement) qs.set('acceptedAgreement', 'true');
    if (context.registrationType) qs.set('registrationType', context.registrationType);
    if (context.preRegCode) qs.set('preRegCode', context.preRegCode);
    return { redirected: false, externalUrl: `/auth/callback?${qs.toString()}` };
  }

  savePendingGoogleOAuthContext(context);

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getAuthRedirectUrl('/auth/callback'),
      queryParams: {
        prompt: 'select_account',
      },
    },
  });

  if (error) {
    clearPendingGoogleOAuthContext();
    throw new Error(formatSupabaseAuthError(error));
  }

  if (!data?.url) {
    clearPendingGoogleOAuthContext();
    throw new Error('Could not start Google sign-in redirect. Please try again.');
  }

  return { redirected: true };
}

export async function signUpWithSupabaseEmail(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<{ needsEmailConfirmation: boolean; accessToken: string | null }> {
  await loadPublicAppConfig();
  const supabase = await ensureSupabaseBrowserClient();
  if (!supabase) {
    throw new Error('Supabase authentication is not configured.');
  }
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      emailRedirectTo: getAuthRedirectUrl('/auth/callback'),
      data: {
        full_name: input.fullName.trim(),
      },
    },
  });
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
  return {
    needsEmailConfirmation: !data.session?.access_token,
    accessToken: data.session?.access_token || null,
  };
}

export async function signInWithSupabaseEmail(
  email: string,
  password: string
): Promise<{ accessToken: string }> {
  const supabase = await ensureSupabaseBrowserClient();
  if (!supabase) {
    throw new Error('Supabase authentication is not configured.');
  }
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
  if (!data.session?.access_token) {
    throw new Error('Please check your email and confirm your account before logging in.');
  }
  return { accessToken: data.session.access_token };
}

export async function resendSupabaseConfirmationEmail(email: string): Promise<void> {
  await loadPublicAppConfig();
  const supabase = await ensureSupabaseBrowserClient();
  if (!supabase) {
    throw new Error('Supabase authentication is not configured.');
  }
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: {
      emailRedirectTo: getAuthRedirectUrl('/auth/callback'),
    },
  });
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
}

export async function sendSupabasePasswordReset(email: string): Promise<void> {
  await loadPublicAppConfig();
  const supabase = await ensureSupabaseBrowserClient();
  if (!supabase) {
    throw new Error('Supabase authentication is not configured.');
  }
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: getAuthRedirectUrl('/auth/callback?type=recovery'),
  });
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
}

export async function signOutSupabase(): Promise<void> {
  clearPendingGoogleOAuthContext();
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore client-side Supabase sign-out errors
  }
}
