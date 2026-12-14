import { FormEvent, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle2, KeyRound, Loader2, Lock } from 'lucide-react';
import type { AuthSession } from '../types';
import { apiRequest } from '../lib/api';
import { getAuthRedirectUrl } from '../lib/config';
import {
  clearPendingGoogleOAuthContext,
  ensureSupabaseBrowserClient,
  formatSupabaseAuthError,
  readPendingGoogleOAuthContext,
  savePendingGoogleOAuthContext,
} from '../lib/supabase';
import { BrandMark } from './BrandMark';

interface AuthCallbackViewProps {
  onAuthenticated: (session: AuthSession, redirectTo: string) => void;
  onNavigate: (to: string) => void;
}

interface ExchangeResponse extends AuthSession {
  ok?: boolean;
  role?: 'admin' | 'user';
  redirectTo?: string;
  requiresAdminPasscode?: boolean;
  requires2FA?: boolean;
  pendingToken?: string;
}

export function AuthCallbackView({ onAuthenticated, onNavigate }: AuthCallbackViewProps) {
  const handledRef = useRef(false);
  const mountedRef = useRef(true);
  const [statusMessage, setStatusMessage] = useState('Completing your sign-in...');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nonAdminRedirect, setNonAdminRedirect] = useState(false);

  // Admin passcode / 2FA challenge after Google sign-in
  const [adminChallenge, setAdminChallenge] = useState<{
    pendingToken: string;
    email: string;
    requiresPasscode: boolean;
    requires2FA: boolean;
  } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [verifyingChallenge, setVerifyingChallenge] = useState(false);

  // Supabase password recovery state
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [updatingRecovery, setUpdatingRecovery] = useState(false);
  const [recoverySuccess, setRecoverySuccess] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    async function runCallback() {
      const url = new URL(window.location.href);
      const searchParams = url.searchParams;
      const hashRaw = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
      const hashParams = new URLSearchParams(hashRaw);

      const authType = (searchParams.get('type') || hashParams.get('type') || '').toLowerCase();

      if (searchParams.get('startGoogle') === '1') {
        const intentParam = searchParams.get('intent') === 'admin' ? 'admin' : 'tenant';
        const modeParam = searchParams.get('mode') === 'register' ? 'register' : 'login';
        const returnToParam =
          searchParams.get('returnTo') || (intentParam === 'admin' ? '/admin' : '/portal');
        const acceptedAgreement = searchParams.get('acceptedAgreement') === 'true';
        const registrationType =
          searchParams.get('registrationType') === 'pre_registered' ? 'pre_registered' : 'new';
        const preRegCode = searchParams.get('preRegCode') || undefined;

        if (mountedRef.current) setStatusMessage('Redirecting to Google Sign-In...');
        window.history.replaceState({}, '', '/auth/callback');
        try {
          const supabaseClient = await ensureSupabaseBrowserClient();
          if (!supabaseClient) {
            throw new Error('Google sign-in is not configured yet.');
          }
          savePendingGoogleOAuthContext({
            mode: modeParam,
            intent: intentParam,
            acceptedAgreement,
            registrationType,
            preRegCode,
            returnTo: returnToParam.startsWith('/') ? returnToParam : '/portal',
          });
          const { error } = await supabaseClient.auth.signInWithOAuth({
            provider: 'google',
            options: {
              redirectTo: getAuthRedirectUrl('/auth/callback'),
              queryParams: {
                prompt: 'select_account',
              },
            },
          });
          if (error) throw error;
        } catch (err) {
          clearPendingGoogleOAuthContext();
          if (mountedRef.current) {
            setErrorMessage(formatSupabaseAuthError(err));
          }
        }
        return;
      }

      const pendingAdminToken = searchParams.get('pendingAdmin')?.trim();
      if (pendingAdminToken) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        if (mountedRef.current) {
          setAdminChallenge({
            pendingToken: pendingAdminToken,
            email: '',
            requiresPasscode: true,
            requires2FA: false,
          });
        }
        return;
      }

      const oauthError =
        searchParams.get('error_description') ||
        searchParams.get('error') ||
        searchParams.get('error_code') ||
        hashParams.get('error_description') ||
        hashParams.get('error');

      if (oauthError) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        if (mountedRef.current) {
          setErrorMessage(formatSupabaseAuthError(oauthError));
        }
        return;
      }

      const supabase = await ensureSupabaseBrowserClient();
      if (!supabase) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        if (mountedRef.current) {
          setErrorMessage(
            'Supabase authentication is not configured yet. Please check your environment settings or log in with email.'
          );
        }
        return;
      }

      const pending = readPendingGoogleOAuthContext();
      const code = searchParams.get('code')?.trim();
      const hashAccessToken = hashParams.get('access_token')?.trim();
      const hashRefreshToken = hashParams.get('refresh_token')?.trim();

      let accessToken: string | null = null;

      try {
        if (code) {
          if (mountedRef.current) setStatusMessage('Verifying authorization code...');
          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          window.history.replaceState({}, '', '/auth/callback');
          if (error || !data.session?.access_token) {
            throw new Error(
              formatSupabaseAuthError(
                error || 'Failed to complete sign-in. Please try again.'
              )
            );
          }
          accessToken = data.session.access_token;
        } else if (hashAccessToken) {
          window.history.replaceState({}, '', '/auth/callback');
          if (hashRefreshToken) {
            const { data, error } = await supabase.auth.setSession({
              access_token: hashAccessToken,
              refresh_token: hashRefreshToken,
            });
            if (error || !data.session?.access_token) {
              throw new Error(formatSupabaseAuthError(error || 'Could not establish session.'));
            }
            accessToken = data.session.access_token;
          } else {
            accessToken = hashAccessToken;
          }
        } else {
          const { data: existingData, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) {
            throw new Error(formatSupabaseAuthError(sessionError));
          }
          if (existingData.session?.access_token) {
            accessToken = existingData.session.access_token;
          } else {
            const resolvedToken = await new Promise<string | null>((resolve) => {
              let settled = false;
              const finish = (tok: string | null) => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                subscription.unsubscribe();
                resolve(tok);
              };
              const {
                data: { subscription },
              } = supabase.auth.onAuthStateChange((_event, sess) => {
                if (sess?.access_token) {
                  finish(sess.access_token);
                }
              });
              const timer = window.setTimeout(() => finish(null), 1500);
            });
            if (resolvedToken) {
              accessToken = resolvedToken;
            } else {
              throw new Error(
                'Missing authorization code from sign-in redirect. Please try logging in again.'
              );
            }
          }
        }

        if (authType === 'recovery') {
          clearPendingGoogleOAuthContext();
          if (mountedRef.current) {
            setRecoveryMode(true);
          }
          return;
        }

        if (mountedRef.current) setStatusMessage('Loading your account...');
        const res = await apiRequest<ExchangeResponse>('/api/auth/supabase-exchange', {
          method: 'POST',
          body: {
            accessToken,
            mode: pending?.mode,
            intent: pending?.intent,
            acceptedAgreement: pending?.acceptedAgreement,
            registrationType: pending?.registrationType,
            preRegCode: pending?.preRegCode,
          },
        });

        clearPendingGoogleOAuthContext();

        if (
          (res.requiresAdminPasscode || res.requires2FA) &&
          res.pendingToken &&
          mountedRef.current
        ) {
          setAdminChallenge({
            pendingToken: res.pendingToken,
            email: res.user?.email || '',
            requiresPasscode: Boolean(res.requiresAdminPasscode),
            requires2FA: Boolean(res.requires2FA),
          });
          return;
        }

        const role = res.user?.role || res.role || 'user';
        const safeTarget =
          role === 'admin'
            ? '/admin'
            : pending?.returnTo && pending.returnTo.startsWith('/portal')
            ? pending.returnTo
            : '/portal';

        if (mountedRef.current) {
          onAuthenticated(res, safeTarget);
        }
      } catch (err) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        const msg = formatSupabaseAuthError(err);
        if (pending?.intent === 'admin' && msg.toLowerCase().includes('administrator privileges')) {
          if (mountedRef.current) setNonAdminRedirect(true);
        }
        try {
          await supabase.auth.signOut();
        } catch {
          // ignore cleanup failure
        }
        if (mountedRef.current) {
          setErrorMessage(msg);
        }
      }
    }

    void runCallback();
  }, [onAuthenticated]);

  const handleVerifyAdminChallenge = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminChallenge) return;
    setErrorMessage(null);
    setVerifyingChallenge(true);
    try {
      const session = await apiRequest<ExchangeResponse>('/api/auth/admin/verify-passcode', {
        method: 'POST',
        body: {
          pendingToken: adminChallenge.pendingToken,
          passcode: adminChallenge.requiresPasscode ? passcode : undefined,
          totpCode: adminChallenge.requires2FA ? totpCode : undefined,
        },
      });
      onAuthenticated(session, '/admin');
    } catch (err) {
      setErrorMessage((err as Error).message || 'Verification failed. Please check your passcode.');
    } finally {
      setVerifyingChallenge(false);
    }
  };

  const handleRecoverySubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (newPassword.length < 8) {
      setErrorMessage('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }
    setUpdatingRecovery(true);
    try {
      const supabase = await ensureSupabaseBrowserClient();
      if (!supabase) throw new Error('Authentication service unavailable.');
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw new Error(formatSupabaseAuthError(error));
      setRecoverySuccess(true);
    } catch (err) {
      setErrorMessage((err as Error).message || 'Could not update password.');
    } finally {
      setUpdatingRecovery(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#FBF8F3] px-4 py-10 text-[#3B2A22]">
      <div className="mb-6">
        <BrandMark variant="horizontal" />
      </div>

      <div className="w-full max-w-[440px] rounded-[16px] border border-[#EBE1D4] bg-white p-7 text-center">
        {recoveryMode ? (
          recoverySuccess ? (
            <div className="space-y-4">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#E3EAD3] text-[#3B2A22]">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
                Password updated
              </h1>
              <p className="text-[14px] text-[#8A6249]">
                Your password has been changed. You can now sign in with your new password.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="flex min-h-[42px] w-full items-center justify-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
              >
                Continue to login
              </button>
            </div>
          ) : (
            <form onSubmit={handleRecoverySubmit} className="space-y-4 text-left">
              <div className="text-center">
                <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#F3EADF] text-[#3B2A22]">
                  <Lock className="h-5 w-5" />
                </div>
                <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
                  Set a new password
                </h1>
                <p className="mt-1 text-[13px] text-[#8A6249]">
                  Choose a strong password for your account.
                </p>
              </div>
              {errorMessage && (
                <div className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC]/60 px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                  {errorMessage}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                  New password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2.5 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                  Confirm password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2.5 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={updatingRecovery}
                className="flex min-h-[42px] w-full items-center justify-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
              >
                {updatingRecovery ? 'Updating...' : 'Update password'}
              </button>
            </form>
          )
        ) : adminChallenge ? (
          <form onSubmit={handleVerifyAdminChallenge} className="space-y-4 text-left">
            <div className="text-center">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#F3EADF] text-[#3B2A22]">
                <KeyRound className="h-5 w-5" />
              </div>
              <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
                Administrator Verification
              </h1>
              <p className="mt-1 text-[13px] text-[#8A6249]">
                Signed in as <span className="font-medium text-[#3B2A22]">{adminChallenge.email}</span>. Enter your verification credentials to open the Admin Console.
              </p>
            </div>
            {errorMessage && (
              <div className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC]/60 px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                {errorMessage}
              </div>
            )}
            {adminChallenge.requiresPasscode && (
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                  Admin Passcode
                </label>
                <input
                  type="password"
                  required
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter admin passcode"
                  autoFocus
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2.5 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            )}
            {adminChallenge.requires2FA && (
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                  6-Digit 2FA Authenticator Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="000000"
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2.5 font-mono text-[15px] tracking-widest text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            )}
            <div className="flex flex-col gap-2 pt-1 sm:flex-row">
              <button
                type="submit"
                disabled={verifyingChallenge}
                className="flex min-h-[42px] flex-1 items-center justify-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
              >
                {verifyingChallenge ? 'Verifying...' : 'Verify & Open Admin'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/admin')}
                className="flex min-h-[42px] items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : errorMessage ? (
          <div className="space-y-4">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#F3D6CC] text-[#3B2A22]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
              Sign-in could not finish
            </h1>
            <p className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC]/60 px-4 py-3 text-[14px] leading-relaxed text-[#3B2A22]">
              {errorMessage}
            </p>
            <div className="flex flex-col gap-2.5 pt-2 sm:flex-row">
              <button
                type="button"
                onClick={() => onNavigate(nonAdminRedirect ? '/portal' : '/login')}
                className="flex min-h-[42px] flex-1 items-center justify-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
              >
                {nonAdminRedirect ? 'Go to User Portal' : 'Back to log in'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to site
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#8A6249]" />
            <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
              Signing you in
            </h1>
            <p className="text-[14px] text-[#8A6249]">{statusMessage}</p>
          </div>
        )}
      </div>
    </div>
  );
}
