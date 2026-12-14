import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Scale,
  X,
} from 'lucide-react';
import type { AuthSession, DormitorySettings, Room } from '../types';
import {
  FULL_NAME_REGEX,
  PH_MOBILE_REGEX,
  apiRequest,
  evaluatePasswordStrength,
  formatPeso,
  roomRateSuffix,
} from '../lib/api';
import {
  formatSupabaseAuthError,
  isEmbeddedIframe,
  isSupabaseOAuthConfigured,
  resendSupabaseConfirmationEmail,
  startSupabaseGoogleOAuth,
} from '../lib/supabase';
import { getAppName, getPreRegCodePrefix } from '../lib/config';
import { BrandMark } from './BrandMark';

interface RenterAuthModalProps {
  open: boolean;
  variant?: 'modal' | 'page';
  initialMode?: 'login' | 'register' | 'forgot' | 'reset';
  resetToken?: string | null;
  requestedRoom?: Room | null;
  settings?: DormitorySettings | null;
  defaultPhone?: string;
  pendingSummary?: string | null;
  onClose?: () => void;
  onAuthenticated: (session: AuthSession, mode: 'login' | 'register') => void;
  onResetComplete?: () => void;
}

function GoogleGlyph() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

function formatPreRegInput(raw: string, prefix = getPreRegCodePrefix()): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const alnum = cleaned.replace(/-/g, '');
  const cleanPrefix = prefix.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'RES';
  if (alnum.startsWith(cleanPrefix) && alnum.length > cleanPrefix.length) {
    const rest = alnum.slice(cleanPrefix.length, cleanPrefix.length + 8);
    if (rest.length > 4) {
      return `${cleanPrefix}-${rest.slice(0, 4)}-${rest.slice(4, 8)}`;
    }
    return `${cleanPrefix}-${rest}`;
  }
  return cleaned.slice(0, cleanPrefix.length + 11);
}

export function RenterAuthModal({
  open,
  variant = 'modal',
  initialMode = 'login',
  resetToken = null,
  requestedRoom = null,
  settings = null,
  defaultPhone = '',
  pendingSummary = null,
  onClose,
  onAuthenticated,
  onResetComplete,
}: RenterAuthModalProps) {
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(
    resetToken ? 'reset' : initialMode
  );
  const [registrationType, setRegistrationType] = useState<'new' | 'pre_registered'>('new');
  const [preRegCode, setPreRegCode] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [externalGoogleUrl, setExternalGoogleUrl] = useState<string | null>(null);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providers, setProviders] = useState<{
    supabaseConfigured: boolean;
    supabaseGoogleEnabled: boolean;
    supabaseReachable: boolean;
    directGoogleEnabled: boolean;
  }>({
    supabaseConfigured: isSupabaseOAuthConfigured(),
    supabaseGoogleEnabled: false,
    supabaseReachable: true,
    directGoogleEnabled: false,
  });

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Email OTP state (Email Create Account)
  const [emailChallengeToken, setEmailChallengeToken] = useState<string | null>(null);
  const [emailChallengeAddr, setEmailChallengeAddr] = useState<string>('');
  const [emailDeliveryMode, setEmailDeliveryMode] = useState<'smtp' | 'preview_log'>('smtp');
  const [emailCode, setEmailCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [termsDialogChecked, setTermsDialogChecked] = useState(false);
  const [termsModalMode, setTermsModalMode] = useState<
    'view' | 'email_submit' | 'google' | null
  >(null);
  const [needsConfirmationResend, setNeedsConfirmationResend] = useState(false);

  const codePlaceholder = `${getPreRegCodePrefix()}-XXXX-XXXX`;
  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  function clearFeedback() {
    if (error) setError(null);
    if (successMsg) setSuccessMsg(null);
    if (needsConfirmationResend) setNeedsConfirmationResend(false);
  }

  function resetOtpState() {
    setEmailChallengeToken(null);
    setEmailChallengeAddr('');
    setEmailCode('');
    setResendCooldown(0);
  }

  function switchMode(next: 'login' | 'register' | 'forgot' | 'reset') {
    setAuthMode(next);
    setError(null);
    setSuccessMsg(null);
    setNeedsConfirmationResend(false);
    setAcceptedTerms(false);
    setTermsModalMode(null);
    setExternalGoogleUrl(null);
    resetOtpState();
    if (next === 'forgot') {
      setPassword('');
      setConfirmPassword('');
    }
  }

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  useEffect(() => {
    setTermsDialogChecked(false);
  }, [termsModalMode]);

  useEffect(() => {
    if (!open) {
      setTermsModalMode(null);
      setTermsDialogChecked(false);
      return;
    }
    setAuthMode(resetToken ? 'reset' : initialMode);
    setRegistrationType('new');
    setPreRegCode('');
    setError(null);
    setSuccessMsg(null);
    setAcceptedTerms(false);
    setTermsDialogChecked(false);
    setTermsModalMode(null);
    setExternalGoogleUrl(null);
    resetOtpState();
    if (defaultPhone) {
      setPhone((prev) => prev || defaultPhone);
    }
    fetch('/api/auth/providers', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setProviders({
            supabaseConfigured: Boolean(data.supabaseConfigured),
            supabaseGoogleEnabled: Boolean(data.supabaseGoogleEnabled),
            supabaseReachable: data.supabaseReachable !== false,
            directGoogleEnabled: Boolean(data.directGoogleEnabled),
          });
        }
      })
      .catch(() => {})
      .finally(() => setProvidersLoaded(true));
  }, [initialMode, open, defaultPhone, resetToken]);

  if (!open) return null;

  async function launchGoogleOAuth() {
    setError(null);
    setSuccessMsg(null);
    setExternalGoogleUrl(null);
    if (authMode === 'register' && registrationType === 'pre_registered' && !preRegCode.trim()) {
      setError(`Enter the pre-registration code (${codePlaceholder}) provided by your residence admin.`);
      return;
    }
    if (
      providersLoaded &&
      !providers.directGoogleEnabled &&
      providers.supabaseConfigured &&
      !providers.supabaseReachable
    ) {
      setError('Could not connect to Supabase Authentication. Check your internet connection or try again shortly.');
      return;
    }
    if (
      providersLoaded &&
      !providers.directGoogleEnabled &&
      providers.supabaseConfigured &&
      !providers.supabaseGoogleEnabled
    ) {
      setError('Google sign-in is not enabled in Supabase Authentication yet. Enable Google under Authentication -> Providers in Supabase, or log in with email.');
      return;
    }

    setGoogleBusy(true);
    try {
      const returnTo = requestedRoom
        ? `/portal?tab=applications&room=${encodeURIComponent(requestedRoom.id)}`
        : '/portal';
      const result = await startSupabaseGoogleOAuth({
        mode: authMode === 'register' ? 'register' : 'login',
        acceptedAgreement: authMode === 'register' ? true : undefined,
        registrationType: authMode === 'register' ? registrationType : undefined,
        preRegCode:
          authMode === 'register' && registrationType === 'pre_registered'
            ? preRegCode.trim()
            : undefined,
        returnTo,
      });
      if (result.externalUrl) {
        setExternalGoogleUrl(result.externalUrl);
        setGoogleBusy(false);
      }
    } catch (err) {
      setGoogleBusy(false);
      setError(formatSupabaseAuthError(err));
    }
  }

  function handleGoogleClick() {
    setError(null);
    setSuccessMsg(null);
    if (authMode === 'register' && registrationType === 'pre_registered' && !preRegCode.trim()) {
      setError(`Enter the pre-registration code (${codePlaceholder}) provided by your residence admin first.`);
      return;
    }
    if (authMode === 'register' && !acceptedTerms) {
      setTermsModalMode('google');
      return;
    }
    void launchGoogleOAuth();
  }

  async function requestRegisterEmailCode(): Promise<boolean> {
    setError(null);
    setSuccessMsg(null);
    if (!email.trim()) {
      setError('Enter your email or Gmail address first.');
      return false;
    }
    if (registrationType === 'pre_registered' && !preRegCode.trim()) {
      setError(`Enter the pre-registration code (${codePlaceholder}) from your residence admin.`);
      return false;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        challengeToken: string;
        email: string;
        deliveryMode: 'smtp' | 'preview_log';
      }>('/api/auth/tenant/request-email-code', {
        method: 'POST',
        body: {
          email: email.trim(),
          registrationType,
          preRegCode: registrationType === 'pre_registered' ? preRegCode.trim() : undefined,
        },
      });
      setEmailChallengeToken(res.challengeToken);
      setEmailChallengeAddr(res.email);
      setEmailDeliveryMode(res.deliveryMode);
      setEmailCode('');
      setResendCooldown(30);
      setSuccessMsg(
        res.deliveryMode === 'smtp'
          ? `6-digit verification code sent to ${res.email}. Check your Gmail inbox or Spam folder.`
          : `Verification code prepared for ${res.email} (recorded in server outbox because SMTP is not configured).`
      );
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function executeEmailRegister() {
    setError(null);
    if (!emailChallengeToken) {
      await requestRegisterEmailCode();
      return;
    }
    if (!/^\d{6}$/.test(emailCode.trim())) {
      setError('Enter the 6-digit verification code sent to your email.');
      return;
    }
    setBusy(true);
    try {
      const cleanFirst = firstName.trim();
      const cleanLast = lastName.trim();
      const composedFullName = `${cleanFirst} ${cleanLast}`.trim();
      const session = await apiRequest<AuthSession>('/api/auth/tenant/register', {
        method: 'POST',
        body: {
          firstName: cleanFirst,
          lastName: cleanLast,
          fullName: composedFullName,
          email: email.trim(),
          phone: phone.trim(),
          password,
          acceptedAgreement: true,
          registrationType,
          preRegCode: registrationType === 'pre_registered' ? preRegCode.trim() : undefined,
          challengeToken: emailChallengeToken,
          emailCode: emailCode.trim(),
        },
      });
      setPassword('');
      setConfirmPassword('');
      setAcceptedTerms(false);
      setTermsModalMode(null);
      resetOtpState();
      onAuthenticated(session, 'register');
    } catch (err) {
      setTermsModalMode(null);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (authMode === 'forgot') {
      setBusy(true);
      try {
        const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        setSuccessMsg(res.message || 'If the email is registered, a link was sent.');
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (authMode === 'reset') {
      if (!resetToken) {
        setError('This reset link is invalid or expired.');
        return;
      }
      if (!strength.valid) {
        setError('Password must be 8+ characters with uppercase, lowercase, number, and symbol.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setBusy(true);
      try {
        await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          body: { token: resetToken, newPassword: password },
        });
        setPassword('');
        setConfirmPassword('');
        setAuthMode('login');
        setSuccessMsg('Password updated. Log in to continue.');
        onResetComplete?.();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (authMode === 'register') {
      if (registrationType === 'pre_registered' && !preRegCode.trim()) {
        setError(`Enter the pre-registration code (${codePlaceholder}) provided by your residence admin.`);
        return;
      }
      if (!firstName.trim() || !FULL_NAME_REGEX.test(firstName.trim())) {
        setError('Enter your first name using letters only.');
        return;
      }
      if (!lastName.trim() || !FULL_NAME_REGEX.test(lastName.trim())) {
        setError('Enter your last name using letters only.');
        return;
      }
      if (!PH_MOBILE_REGEX.test(phone.trim())) {
        setError('Mobile number must be 11 digits starting with 09.');
        return;
      }
      if (!strength.valid) {
        setError('Password must be 8+ characters with uppercase, lowercase, number, and symbol.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (!acceptedTerms) {
        setTermsModalMode('email_submit');
        return;
      }
      await executeEmailRegister();
      return;
    }

    setBusy(true);
    setNeedsConfirmationResend(false);
    try {
      const resp = await fetch('/api/auth/tenant/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });
      const data = (await resp.json().catch(() => ({}))) as AuthSession & {
        error?: string;
        needsEmailConfirmation?: boolean;
      };
      if (!resp.ok) {
        if (data.needsEmailConfirmation) {
          setNeedsConfirmationResend(true);
        }
        throw new Error(data.error || `Login failed (${resp.status})`);
      }
      setPassword('');
      onAuthenticated(data, 'login');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResendConfirmation() {
    if (!email.trim()) return;
    setBusy(true);
    try {
      await resendSupabaseConfirmationEmail(email.trim());
      setNeedsConfirmationResend(false);
      setError(null);
      setSuccessMsg(`Confirmation link resent to ${email.trim()}. Check your email before logging in.`);
    } catch (err) {
      setError(formatSupabaseAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAcceptTermsModal() {
    if (!termsDialogChecked) return;
    setAcceptedTerms(true);
    if (termsModalMode === 'google') {
      setTermsModalMode(null);
      await launchGoogleOAuth();
      return;
    }
    if (termsModalMode === 'email_submit') {
      setTermsModalMode(null);
      await executeEmailRegister();
      return;
    }
    setTermsModalMode(null);
  }

  const headerTitle =
    authMode === 'login'
      ? 'Log in'
      : authMode === 'register'
      ? 'Create account'
      : authMode === 'forgot'
      ? 'Forgot password'
      : 'Reset password';

  const submitLabel = busy
    ? authMode === 'login'
      ? 'Logging in...'
      : authMode === 'register'
      ? emailChallengeToken
        ? 'Creating account...'
        : 'Sending code...'
      : authMode === 'forgot'
      ? 'Sending link...'
      : 'Updating...'
    : authMode === 'register'
    ? emailChallengeToken
      ? 'Verify code & create account'
      : 'Send verification code'
    : headerTitle;

  const businessName = settings?.businessName || getAppName();

  const cardBody = (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#EBE1D4] bg-white px-6 py-4">
        <div className="flex min-w-0 items-center gap-3">
          {variant !== 'page' && (
            <>
              <BrandMark variant="compact" />
              <div className="h-7 w-px shrink-0 bg-[#EBE1D4]" />
            </>
          )}
          <div className="min-w-0">
            <h2 className="font-display truncate text-[22px] font-semibold text-[#3B2A22]">
              {headerTitle}
            </h2>
            {requestedRoom && (
              <p className="truncate text-[13px] text-[#3B2A22]">
                {requestedRoom.roomNumber} ·{' '}
                <span className="font-mono font-medium">
                  {formatPeso(requestedRoom.monthlyRate)}
                </span>{' '}
                {roomRateSuffix(requestedRoom)}
              </p>
            )}
          </div>
        </div>
        {variant === 'modal' && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-[10px] text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <div className="pb-safe space-y-4 overflow-y-auto bg-white p-6">
        {pendingSummary && (
          <div className="rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-4 py-3 text-[13px] text-[#3B2A22]">
            <div className="font-semibold text-[#3B2A22]">Selected room</div>
            <div className="mt-0.5">{pendingSummary}</div>
          </div>
        )}

        {(authMode === 'login' || authMode === 'register') && (
          <div className="grid grid-cols-2 gap-1 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`min-h-[40px] rounded-[99px] py-2 text-[13px] font-semibold transition-colors ${
                authMode === 'login'
                  ? 'bg-white text-[#3B2A22]'
                  : 'text-[#3B2A22] hover:bg-white/50'
              }`}
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`min-h-[40px] rounded-[99px] py-2 text-[13px] font-semibold transition-colors ${
                authMode === 'register'
                  ? 'bg-white text-[#3B2A22]'
                  : 'text-[#3B2A22] hover:bg-white/50'
              }`}
            >
              Create account
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="space-y-2 rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC] px-3.5 py-2.5 text-[14px] font-medium text-[#3B2A22]"
          >
            <div>{error}</div>
            {needsConfirmationResend && email.trim() && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResendConfirmation()}
                className="text-[13px] font-semibold text-[#3B2A22] underline hover:opacity-80 disabled:opacity-50"
              >
                Resend confirmation email
              </button>
            )}
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="rounded-[10px] border border-[#D2DEC0] bg-[#E3EAD3] px-3.5 py-2.5 text-[14px] font-medium text-[#3B2A22]"
          >
            {successMsg}
          </div>
        )}

        <>
            {/* Pre-registration selector appears on Create Account before Google or Email so it works for both */}
            {authMode === 'register' && (
              <div className="space-y-3 rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] p-3.5">
                <div className="text-[13px] font-semibold text-[#3B2A22]">
                  Registration type
                </div>
                <div className="grid grid-cols-2 gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRegistrationType('new');
                      setPreRegCode('');
                      resetOtpState();
                      clearFeedback();
                    }}
                    className={`min-h-[36px] rounded-[99px] px-2.5 py-1 text-[13px] font-semibold transition-colors ${
                      registrationType === 'new'
                        ? 'bg-white text-[#3B2A22]'
                        : 'text-[#3B2A22] hover:bg-white/50'
                    }`}
                  >
                    Not pre-registered
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRegistrationType('pre_registered');
                      resetOtpState();
                      clearFeedback();
                    }}
                    className={`min-h-[36px] rounded-[99px] px-2.5 py-1 text-[13px] font-semibold transition-colors ${
                      registrationType === 'pre_registered'
                        ? 'bg-white text-[#3B2A22]'
                        : 'text-[#3B2A22] hover:bg-white/50'
                    }`}
                  >
                    Pre-registered (Admin code)
                  </button>
                </div>

                {registrationType === 'pre_registered' && (
                  <div className="pt-1">
                    <label
                      htmlFor="auth-prereg-code"
                      className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[#3B2A22]"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-[#8A6249]" />
                      Pre-registration code
                    </label>
                    <input
                      id="auth-prereg-code"
                      type="text"
                      required
                      value={preRegCode}
                      onChange={(e) => {
                        clearFeedback();
                        setPreRegCode(formatPreRegInput(e.target.value));
                      }}
                      placeholder={codePlaceholder}
                      className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] font-medium tracking-wider text-[#3B2A22] uppercase focus:border-[#3B2A22] focus:outline-none"
                    />
                    <p className="mt-1 text-[12px] text-[#3B2A22]">
                      Enter the code given by dormitory management to link your assigned room and bills.
                    </p>
                  </div>
                )}
              </div>
            )}

            {(authMode === 'login' || authMode === 'register') && (
              <>
                {externalGoogleUrl ? (
                  <a
                    href={externalGoogleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setExternalGoogleUrl(null)}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-[10px] border border-[#3B2A22] bg-[#FBF8F3] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    <GoogleGlyph />
                    Open Google Sign-In in new tab
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={handleGoogleClick}
                    disabled={googleBusy || busy}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                  >
                    <GoogleGlyph />
                    {googleBusy ? 'Preparing Google Sign-In...' : 'Continue with Google'}
                  </button>
                )}

                <div className="relative flex items-center">
                  <div className="flex-grow border-t border-[#EBE1D4]" />
                  <span className="px-3 text-[13px] text-[#8A6249]">or</span>
                  <div className="flex-grow border-t border-[#EBE1D4]" />
                </div>
              </>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {authMode === 'register' && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="auth-firstname"
                        className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]"
                      >
                        First name
                      </label>
                      <input
                        id="auth-firstname"
                        type="text"
                        required
                        minLength={1}
                        autoComplete="given-name"
                        value={firstName}
                        onChange={(e) => {
                          clearFeedback();
                          setFirstName(e.target.value);
                        }}
                        placeholder="First name"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="auth-lastname"
                        className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]"
                      >
                        Last name
                      </label>
                      <input
                        id="auth-lastname"
                        type="text"
                        required
                        minLength={1}
                        autoComplete="family-name"
                        value={lastName}
                        onChange={(e) => {
                          clearFeedback();
                          setLastName(e.target.value);
                        }}
                        placeholder="Last name"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="auth-phone"
                      className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]"
                    >
                      Mobile number
                    </label>
                    <input
                      id="auth-phone"
                      type="tel"
                      required
                      autoComplete="tel"
                      maxLength={11}
                      value={phone}
                      onChange={(e) => {
                        clearFeedback();
                        setPhone(e.target.value);
                      }}
                      placeholder="09XXXXXXXXX"
                      className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </>
              )}

              {authMode !== 'reset' && (
                <div>
                  <label
                    htmlFor="auth-email"
                    className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]"
                  >
                    Email / Gmail
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="auth-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => {
                        clearFeedback();
                        setEmail(e.target.value);
                        if (emailChallengeToken) {
                          setEmailChallengeToken(null);
                          setEmailCode('');
                        }
                      }}
                      placeholder="name@gmail.com"
                      className="min-h-[42px] min-w-0 flex-1 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    />
                    {authMode === 'register' && (
                      <button
                        type="button"
                        disabled={busy || !email.trim() || resendCooldown > 0}
                        onClick={() => void requestRegisterEmailCode()}
                        className="min-h-[42px] shrink-0 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#EADCCB] disabled:opacity-55"
                      >
                        {emailChallengeToken
                          ? resendCooldown > 0
                            ? `${resendCooldown}s`
                            : 'Resend'
                          : 'Send code'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {authMode === 'register' && emailChallengeToken && (
                <div className="rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="auth-email-code"
                      className="text-[13px] font-semibold text-[#3B2A22]"
                    >
                      Gmail verification code
                    </label>
                    <span className="text-[12px] text-[#8A6249]">
                      Sent to {emailChallengeAddr}
                      {emailDeliveryMode === 'preview_log' ? ' (outbox log)' : ''}
                    </span>
                  </div>
                  <input
                    id="auth-email-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={emailCode}
                    onChange={(e) => {
                      clearFeedback();
                      setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="Enter 6-digit code"
                    className="mt-2 min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[16px] font-medium tracking-[0.25em] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              )}

              {authMode !== 'forgot' && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="auth-password"
                      className="block text-[13px] font-semibold text-[#3B2A22]"
                    >
                      {authMode === 'reset' ? 'New password' : 'Password'}
                    </label>
                    {authMode === 'login' && (
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={authMode === 'login' ? undefined : 8}
                      autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => {
                        clearFeedback();
                        setPassword(e.target.value);
                      }}
                      placeholder="Enter password"
                      className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white py-2 pl-3 pr-10 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 flex min-h-[38px] min-w-[38px] -translate-y-1/2 items-center justify-center text-[#8A6249] hover:text-[#3B2A22]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}

              {(authMode === 'register' || authMode === 'reset') && (
                <div>
                  <label
                    htmlFor="auth-confirm"
                    className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]"
                  >
                    Confirm password
                  </label>
                  <input
                    id="auth-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => {
                      clearFeedback();
                      setConfirmPassword(e.target.value);
                    }}
                    placeholder="Confirm password"
                    className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              )}

              {authMode === 'register' && (
                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                  <span>
                    {acceptedTerms
                      ? 'Terms & Occupancy Agreement accepted.'
                      : 'Review and accept Terms & Conditions to register.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setTermsModalMode('view')}
                    className="shrink-0 font-semibold text-[#8A6249] underline hover:text-[#3B2A22]"
                  >
                    Read Terms
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={busy || googleBusy}
                className="flex min-h-[44px] w-full items-center justify-center rounded-[10px] bg-[#3B2A22] py-2.5 text-[15px] font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
              >
                {submitLabel}
              </button>

              {authMode === 'login' && (
                <div className="border-t border-[#EBE1D4] pt-3 text-center text-[13px]">
                  <button
                    type="button"
                    onClick={() => {
                      switchMode('register');
                      setRegistrationType('pre_registered');
                    }}
                    className="font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    Pre-registered by admin? Enter your resident code
                  </button>
                </div>
              )}

              {authMode === 'forgot' && (
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="w-full py-1.5 text-center text-[13px] font-semibold text-[#3B2A22] hover:underline"
                >
                  Back to log in
                </button>
              )}

              {authMode === 'reset' && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px]">
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="font-semibold text-[#8A6249] hover:underline"
                  >
                    Request new link
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="font-semibold text-[#3B2A22] hover:underline"
                  >
                    Back to log in
                  </button>
                </div>
              )}
            </form>
        </>
      </div>
    </>
  );

  const termsEmail = settings?.email?.trim() || '';
  const termsDueDay = settings?.dueDay || 5;
  const parsedHouseRules = (settings?.houseRules || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const termsOverlay = termsModalMode && (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[#3B2A22]/60 p-0 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) setTermsModalMode(null);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Terms and Conditions"
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[#EBE1D4] bg-white sm:max-w-xl sm:rounded-[16px]"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[#EBE1D4] bg-[#FBF8F3] px-6 py-5">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[#DDD0BF] bg-[#EADCCB] text-[#3B2A22]">
              <Scale className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[12px] font-semibold uppercase tracking-wide text-[#8A6249]">
                Resident Occupancy Agreement
              </div>
              <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                Terms &amp; Conditions
              </h3>
              <p className="truncate text-[13px] text-[#3B2A22]">
                {businessName} · Republic Act No. 10173 Compliant
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setTermsModalMode(null)}
            aria-label="Close terms and conditions"
            className="flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="shrink-0 border-b border-[#EBE1D4] bg-[#F3EADF] px-6 py-2.5 text-[13px] text-[#3B2A22]">
          Please review all articles carefully prior to creating your resident account.
        </div>

        <div className="divide-y divide-[#EBE1D4] overflow-y-auto px-6 py-2 text-[14px] leading-relaxed text-[#3B2A22]">
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">01</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                Eligibility &amp; Account Accuracy
              </span>
            </div>
            <p className="mt-1">
              Applicants represent that all personal details, active Philippine mobile numbers, email addresses, and emergency contacts provided are true and current. Applicants under 18 years of age must register with valid parent or legal guardian details prior to check-in.
            </p>
          </div>
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">02</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                Room Applications, Pre-Registration &amp; Bed Allocation
              </span>
            </div>
            <p className="mt-1">
              Submitting an application does not guarantee immediate reservation; occupancy takes effect only upon administrative review and confirmation. Pre-registered boarders must claim using the official admin-issued code. Subleasing or unauthorized room transfers are strictly prohibited.
            </p>
          </div>
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">03</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                Monthly Rent, Utilities &amp; Payment Verification
              </span>
            </div>
            <p className="mt-1">
              Monthly rental charges and utility shares follow the scheduled billing cycle (monthly due day <span className="font-mono font-medium">{termsDueDay}</span> or lease billing date). Cash payments are receipted at the office; electronic transfers require clear proof of payment and remain subject to verification.
            </p>
          </div>
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">04</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                Security Deposit &amp; Clearance Upon Move-Out
              </span>
            </div>
            <p className="mt-1">
              Security deposits and advance credits are applied against unpaid rent, utility shares, or verified fixture damages. Refundable balances are released only after formal move-out notice, room inspection, and key return.
            </p>
          </div>
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">05</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                House Rules &amp; Resident Conduct
              </span>
            </div>
            <p className="mt-1">
              Residents agree to observe quiet hours, visitor limits, sanitation standards, and electrical appliance rules, and to submit formal move-out notice through the Resident Portal prior to departure.
            </p>
          </div>
          <div className="py-4">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[12px] font-medium text-[#8A6249]">06</span>
              <span className="font-display text-[16px] font-semibold text-[#3B2A22]">
                Data Privacy Notice (Republic Act No. 10173)
              </span>
            </div>
            <p className="mt-1">
              Personal records, verification codes, receipts, and maintenance attachments are processed strictly for residency, billing, and safety administration.
              {termsEmail ? ` Data inquiries may be sent to ${termsEmail}.` : ''}
            </p>
          </div>
          {parsedHouseRules.length > 0 && (
            <div className="py-4">
              <div className="flex items-center gap-2 font-display text-[16px] font-semibold text-[#3B2A22]">
                <FileText className="h-4 w-4 text-[#8A6249]" />
                Property House Rules ({businessName})
              </div>
              <ol className="mt-2 space-y-1.5 rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] p-3.5">
                {parsedHouseRules.map((line, index) => (
                  <li key={index} className="flex items-baseline gap-2">
                    <span className="font-mono text-[12px] font-medium tabular-nums text-[#8A6249]">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="text-[#3B2A22]">{line.replace(/^\d+[.)]\s*/, '')}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>

        <div className="pb-safe shrink-0 space-y-3 border-t border-[#EBE1D4] bg-[#FBF8F3] px-6 py-4">
          <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-snug text-[#3B2A22] select-none">
            <input
              type="checkbox"
              checked={termsDialogChecked}
              disabled={busy}
              onChange={(e) => setTermsDialogChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#EBE1D4] accent-[#3B2A22]"
            />
            <span>
              I have read, understood, and agree to the{' '}
              <strong className="font-semibold">Terms &amp; Conditions</strong>,{' '}
              <strong className="font-semibold">House Rules</strong>, and{' '}
              <strong className="font-semibold">Data Privacy Notice (RA 10173)</strong>.
            </span>
          </label>
          <div className="flex flex-col-reverse items-stretch justify-end gap-2.5 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={busy}
              onClick={() => setTermsModalMode(null)}
              className="min-h-[42px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busy || !termsDialogChecked}
              onClick={handleAcceptTermsModal}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-[10px] bg-[#3B2A22] px-5 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {busy
                ? 'Sending verification code...'
                : termsModalMode === 'email_submit'
                ? 'Accept & continue'
                : 'Accept terms'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (variant === 'page') {
    return (
      <>
        <div className="flex w-full max-w-[460px] flex-col items-center">
          <div className="mb-5">
            <BrandMark variant="horizontal" />
          </div>
          <div className="w-full overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
            {cardBody}
          </div>
        </div>
        {termsOverlay}
      </>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/55 p-0 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose && !termsModalMode) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[#EBE1D4] bg-white sm:max-w-[460px] sm:rounded-[16px]"
      >
        {cardBody}
      </div>
      {termsOverlay}
    </div>
  );
}
