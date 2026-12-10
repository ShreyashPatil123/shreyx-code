import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  Terminal,
  User,
  X,
} from 'lucide-react';
import { ecosystemApi } from '../api/ecosystemClient';
import type { AuthStateResponse, VerificationChallengeResult } from '../core/auth/types';
import {
  isFirebaseConfigured,
  loadOrCreateFirestoreProfile,
  signInWithFirebaseGoogle,
} from '../lib/firebase';
import { Button } from './ui/Controls';

export type AuthMode = 'signin' | 'signup' | 'verify_email' | 'otp' | 'forgot';

interface AuthScreenProps {
  /** 'fullscreen' renders the dedicated login-first window; 'modal' is used only for in-workspace account switching. */
  variant?: 'fullscreen' | 'modal';
  open?: boolean;
  authState: AuthStateResponse | null;
  initialMode?: 'signin' | 'signup';
  notice?: string | null;
  onModeChange?: (mode: 'signin' | 'signup') => void;
  onClose?: () => void;
  onAuthenticated: () => Promise<void> | void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const GoogleGlyph: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.48-1.74 4.35-5.27 4.35-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.44l2.53-2.44C16.79 4.1 14.69 3.2 12.17 3.2 7.12 3.2 3.03 7.3 3.03 12.5s4.09 9.3 9.14 9.3c5.27 0 8.77-3.7 8.77-8.92 0-.6-.07-1.18-.19-1.78z"
    />
  </svg>
);

export const AuthScreen: React.FC<AuthScreenProps> = ({
  variant = 'fullscreen',
  open = true,
  authState,
  initialMode = 'signin',
  notice = null,
  onModeChange,
  onClose,
  onAuthenticated,
  onNotify,
}) => {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<VerificationChallengeResult | null>(null);
  const [otpRequested, setOtpRequested] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setError(null);
    }
  }, [open, initialMode]);

  // Listen for Google OAuth popup completion when Google OAuth is configured
  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (data?.type === 'SHREYX_GOOGLE_AUTH_SUCCESS') {
        setGoogleBusy(false);
        void Promise.resolve(onAuthenticated()).then(() => {
          onClose?.();
        });
      } else if (data?.type === 'SHREYX_GOOGLE_AUTH_ERROR') {
        setGoogleBusy(false);
        setError(data.error || 'Google sign-in could not be completed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [open, onAuthenticated, onClose]);

  const passwordStrength = useMemo(() => {
    const val = mode === 'forgot' ? newPassword : password;
    let score = 0;
    if (val.length >= 8) score++;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score++;
    if (/\d/.test(val)) score++;
    if (/[^A-Za-z0-9]/.test(val)) score++;
    const label = score <= 1 ? 'Weak' : score === 2 ? 'Fair' : score === 3 ? 'Good' : 'Strong';
    return { score, label };
  }, [mode, password, newPassword]);

  if (!open) return null;

  const switchPrimaryMode = (next: 'signin' | 'signup') => {
    setMode(next);
    setError(null);
    setChallenge(null);
    onModeChange?.(next);
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.signIn({ email, password, rememberMe });
      onNotify(`Signed in as ${res.account.displayName}.`, 'success');
      await onAuthenticated();
      onClose?.();
    } catch (err) {
      const typed = err as Error & { code?: string };
      if (typed.code === 'EMAIL_NOT_VERIFIED') {
        setMode('verify_email');
        try {
          const resent = await ecosystemApi.resendVerification(email);
          setChallenge(resent.verification);
        } catch {
          // keep error visible
        }
      }
      setError(typed.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.signUp({ email, password, displayName });
      setChallenge(res.verification);
      setCode('');
      setMode('verify_email');
      onNotify('Account created. Enter your verification code to activate.', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.verifyEmail({ email, code: code.trim(), rememberMe });
      onNotify(`Email verified. Welcome, ${res.account.displayName}.`, 'success');
      await onAuthenticated();
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.resendVerification(email);
      setChallenge(res.verification);
      onNotify('Verification code regenerated.', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend code.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.requestLoginOtp(email);
      setChallenge(res.verification);
      setOtpRequested(true);
      setCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send one-time code.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.verifyLoginOtp({ email, code: code.trim(), rememberMe });
      onNotify(`Signed in as ${res.account.displayName}.`, 'success');
      await onAuthenticated();
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid sign-in code.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await ecosystemApi.requestPasswordReset(email);
      setChallenge(res.verification);
      setResetRequested(true);
      setCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send reset code.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await ecosystemApi.resetPassword({ email, code: code.trim(), newPassword });
      onNotify('Password updated. Sign in with your new password.', 'success');
      setPassword('');
      setNewPassword('');
      setCode('');
      setResetRequested(false);
      setChallenge(null);
      switchPrimaryMode('signin');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setBusy(false);
    }
  };

  const googleReady = Boolean(isFirebaseConfigured || authState?.firebaseAuthConfigured || authState?.googleOAuthConfigured);

  const handleGoogleSignIn = async () => {
    if (!googleReady) {
      setError('Google sign-in is not configured on this host.');
      return;
    }
    setError(null);
    setGoogleBusy(true);
    try {
      if (isFirebaseConfigured || authState?.firebaseAuthConfigured) {
        const user = await signInWithFirebaseGoogle();
        const profile = await loadOrCreateFirestoreProfile(user);
        const idToken = await user.getIdToken();
        const synced = await ecosystemApi.syncFirebaseSession({
          idToken,
          profile: {
            displayName: profile.displayName,
            bio: profile.bio,
            avatarColor: profile.avatarColor,
            onboardingCompleted: profile.onboardingCompleted,
            roleFocus: profile.roleFocus,
            defaultRunMode: profile.defaultRunMode,
            preferredTheme: profile.preferredTheme,
          },
        });
        onNotify(`Signed in as ${synced.account.displayName}.`, 'success');
        await onAuthenticated();
        onClose?.();
        return;
      }

      const { authorizeUrl } = await ecosystemApi.startGoogleOAuth();
      const popup = window.open(authorizeUrl, 'shreyx-google-auth', 'width=520,height=640,popup=yes');
      if (!popup) {
        window.location.assign(authorizeUrl);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      if (/popup-closed-by-user/i.test(msg)) {
        setError('Google sign-in window was closed before completing.');
      } else if (/popup-blocked/i.test(msg)) {
        setError('Browser blocked the sign-in popup. Allow popups for this site and try again.');
      } else {
        setError(msg);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSelectKnownAccount = (accEmail: string) => {
    setEmail(accEmail);
    switchPrimaryMode('signin');
  };

  const renderFormBody = () => (
    <div className="w-full">
      {/* Segmented primary mode switch */}
      {(mode === 'signin' || mode === 'signup') && (
        <div
          role="tablist"
          aria-label="Authentication mode"
          className="mb-6 grid grid-cols-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            onClick={() => switchPrimaryMode('signin')}
            className={`h-8 rounded-[5px] text-[12.5px] font-medium transition-colors whitespace-nowrap ${
              mode === 'signin'
                ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-secondary)]'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => switchPrimaryMode('signup')}
            className={`h-8 rounded-[5px] text-[12.5px] font-medium transition-colors whitespace-nowrap ${
              mode === 'signup'
                ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-secondary)]'
            }`}
          >
            Create account
          </button>
        </div>
      )}

      {mode !== 'signin' && mode !== 'signup' && (
        <button
          type="button"
          onClick={() => {
            setMode('signin');
            setOtpRequested(false);
            setResetRequested(false);
            setError(null);
            onModeChange?.('signin');
          }}
          className="mb-5 inline-flex items-center gap-1.5 text-[12px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to sign in</span>
        </button>
      )}

      {notice && !error && (
        <div
          role="status"
          className="mb-4 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-3.5 py-2.5 text-[12px] text-[var(--sx-text-secondary)]"
        >
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-[var(--sx-radius-sm)] border border-[var(--sx-danger)]/40 bg-[var(--sx-danger-surface)] px-3.5 py-2.5 text-[12.5px] text-[var(--sx-danger)]"
        >
          {error}
        </div>
      )}

      {/* Local Dev Outbox Preview (only when SMTP_HOST is unconfigured) */}
      {challenge && challenge.devCodePreview && (
        <div className="mb-4 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-3.5 py-3 text-[12px] text-[var(--sx-text-secondary)]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--sx-text-primary)]">Local verification outbox</span>
            <button
              type="button"
              onClick={() => setCode(challenge.devCodePreview || '')}
              className="font-mono text-[11.5px] text-[var(--sx-info)] hover:underline"
            >
              Fill code
            </button>
          </div>
          <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
            SMTP is not configured on this host. Verification code:{' '}
            <code className="rounded bg-[var(--sx-code-bg)] px-1.5 py-0.5 font-mono text-[12px] font-semibold text-[var(--sx-text-primary)] tabular-nums">
              {challenge.devCodePreview}
            </code>
          </p>
        </div>
      )}

      {/* SIGN IN */}
      {mode === 'signin' && (
        <form onSubmit={handleSignIn} className="space-y-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              {variant === 'modal' ? 'Switch ShreyX Account' : 'Welcome back'}
            </h2>
            <p className="mt-1 text-[13px] text-[var(--sx-text-muted)]">
              Sign in with Google for a persistent cloud account, or use a local account below.
            </p>
          </div>

          {googleReady && (
            <>
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={busy || googleBusy}
                onClick={() => void handleGoogleSignIn()}
                className="h-10 w-full justify-center text-[13.5px]"
              >
                {googleBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleGlyph className="h-4 w-4" />}
                <span>Continue with Google</span>
              </Button>
              <div className="relative flex items-center py-0.5">
                <div className="flex-1 border-t border-[var(--sx-border-subtle)]" />
                <span className="px-3 text-[11.5px] text-[var(--sx-text-muted)]">or sign in with local email</span>
                <div className="flex-1 border-t border-[var(--sx-border-subtle)]" />
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Email address
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.com"
                className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-9 pr-3 text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] transition-colors focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="auth-password" className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
                Password
              </label>
              <button
                type="button"
                onClick={() => {
                  setMode('forgot');
                  setResetRequested(false);
                  setChallenge(null);
                  setError(null);
                }}
                className="text-[12px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
              >
                Forgot password?
              </button>
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-9 pr-10 text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] transition-colors focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-2 inline-flex h-6 w-6 items-center justify-center rounded text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px] text-[var(--sx-text-secondary)]">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--sx-accent)]"
            />
            <span>Remember this device for 30 days</span>
          </label>

          <Button
            type="submit"
            variant={googleReady ? 'secondary' : 'primary'}
            size="md"
            disabled={busy || googleBusy}
            className="h-10 w-full justify-center text-[13.5px]"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Sign in with email</span>
          </Button>

          <div className="flex items-center justify-center pt-1">
            <button
              type="button"
              disabled={busy || googleBusy}
              onClick={() => {
                setMode('otp');
                setOtpRequested(false);
                setChallenge(null);
                setError(null);
              }}
              className="inline-flex items-center gap-1.5 text-[12px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign in with one-time email code instead</span>
            </button>
          </div>
        </form>
      )}

      {/* CREATE ACCOUNT */}
      {mode === 'signup' && (
        <form onSubmit={handleSignUp} className="space-y-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Create your account
            </h2>
            <p className="mt-1 text-[13px] text-[var(--sx-text-muted)]">
              Continue with Google so your account persists across restarts, or create a local email account.
            </p>
          </div>

          {googleReady && (
            <>
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={busy || googleBusy}
                onClick={() => void handleGoogleSignIn()}
                className="h-10 w-full justify-center text-[13.5px]"
              >
                {googleBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleGlyph className="h-4 w-4" />}
                <span>Continue with Google</span>
              </Button>
              <div className="relative flex items-center py-0.5">
                <div className="flex-1 border-t border-[var(--sx-border-subtle)]" />
                <span className="px-3 text-[11.5px] text-[var(--sx-text-muted)]">or create local email account</span>
                <div className="flex-1 border-t border-[var(--sx-border-subtle)]" />
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <label htmlFor="signup-name" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Display name
            </label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <input
                id="signup-name"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Alex Rivera"
                className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-9 pr-3 text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] transition-colors focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="signup-email" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Email address
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <input
                id="signup-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.com"
                className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-9 pr-3 text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] transition-colors focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="signup-password" className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
                Password
              </label>
              {password.length > 0 && (
                <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{passwordStrength.label}</span>
              )}
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters with letters & numbers"
                className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-9 pr-10 text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] transition-colors focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-2 inline-flex h-6 w-6 items-center justify-center rounded text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {password.length > 0 && (
              <div className="grid grid-cols-4 gap-1 pt-1" aria-hidden="true">
                {[1, 2, 3, 4].map((seg) => (
                  <div
                    key={seg}
                    className={`h-1 rounded-full transition-colors ${
                      passwordStrength.score >= seg
                        ? passwordStrength.score >= 3
                          ? 'bg-[var(--sx-success)]'
                          : 'bg-[var(--sx-warning)]'
                        : 'bg-[var(--sx-border-subtle)]'
                    }`}
                  />
                ))}
              </div>
            )}
          </div>

          <Button
            type="submit"
            variant={googleReady ? 'secondary' : 'primary'}
            size="md"
            disabled={busy}
            className="h-10 w-full justify-center text-[13.5px]"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Create account &amp; send code</span>
          </Button>
        </form>
      )}

      {/* EMAIL VERIFICATION */}
      {mode === 'verify_email' && (
        <form onSubmit={handleVerifyEmail} className="space-y-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Verify your email
            </h2>
            <p className="mt-1 text-[13px] text-[var(--sx-text-muted)]">
              Enter the 6-digit code generated for{' '}
              <span className="font-mono text-[var(--sx-text-secondary)]">{email}</span>.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="verify-code" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              6-digit verification code
            </label>
            <input
              id="verify-code"
              type="text"
              inputMode="numeric"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="000000"
              className="h-11 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 font-mono text-[18px] tracking-[0.28em] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none tabular-nums"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <Button type="submit" variant="primary" size="md" disabled={busy} className="h-10 flex-1 justify-center">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              <span>Verify &amp; sign in</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={busy}
              onClick={handleResendVerification}
              className="h-10 whitespace-nowrap"
            >
              Resend code
            </Button>
          </div>
        </form>
      )}

      {/* PASSWORDLESS OTP */}
      {mode === 'otp' && (
        <form onSubmit={otpRequested ? handleVerifyOtp : handleRequestOtp} className="space-y-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Sign in with email code
            </h2>
            <p className="mt-1 text-[13px] text-[var(--sx-text-muted)]">
              Receive a one-time 6-digit login code for your ShreyX account.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="otp-email" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Account email
            </label>
            <input
              id="otp-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
              className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 text-[13.5px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            />
          </div>

          {otpRequested && (
            <div className="space-y-1.5">
              <label htmlFor="otp-code" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                One-time sign-in code
              </label>
              <input
                id="otp-code"
                type="text"
                inputMode="numeric"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="000000"
                className="h-11 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 font-mono text-[18px] tracking-[0.28em] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none tabular-nums"
              />
            </div>
          )}

          <Button type="submit" variant="primary" size="md" disabled={busy} className="h-10 w-full justify-center">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{otpRequested ? 'Verify code & sign in' : 'Send sign-in code'}</span>
          </Button>
        </form>
      )}

      {/* FORGOT / RESET PASSWORD */}
      {mode === 'forgot' && (
        <form onSubmit={resetRequested ? handleCompleteReset : handleRequestReset} className="space-y-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Reset password
            </h2>
            <p className="mt-1 text-[13px] text-[var(--sx-text-muted)]">
              Resetting your password revokes active sessions while preserving device-level GitHub and MCP connections.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reset-email" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Account email
            </label>
            <input
              id="reset-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
              className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 text-[13.5px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            />
          </div>

          {resetRequested && (
            <>
              <div className="space-y-1.5">
                <label htmlFor="reset-code" className="block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                  Reset code
                </label>
                <input
                  id="reset-code"
                  type="text"
                  inputMode="numeric"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="000000"
                  className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 font-mono text-[15px] tracking-[0.22em] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="reset-new-pw" className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
                    New password
                  </label>
                  {newPassword.length > 0 && (
                    <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{passwordStrength.label}</span>
                  )}
                </div>
                <input
                  id="reset-new-pw"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters, letters & numbers"
                  className="h-10 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 text-[13.5px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
              </div>
            </>
          )}

          <Button type="submit" variant="primary" size="md" disabled={busy} className="h-10 w-full justify-center">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{resetRequested ? 'Update password' : 'Send reset code'}</span>
          </Button>
        </form>
      )}
    </div>
  );

  // Modal variant is strictly used inside an already-authenticated workspace for Switch Account
  if (variant === 'modal') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Switch ShreyX Account"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[3px]"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div
          className="relative grid w-full max-w-[820px] overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] motion-safe:animate-[fadeIn_180ms_ease-out] md:grid-cols-[280px_1fr]"
          style={{ boxShadow: 'var(--sx-shadow-floating)' }}
        >
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account switcher"
            className="absolute right-3.5 top-3.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>

          <div className="hidden flex-col justify-between border-r border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-6 md:flex">
            <div className="space-y-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--sx-cta-bg)] font-mono text-[11px] font-bold tracking-tighter text-[var(--sx-cta-fg)]">
                  SX
                </span>
                <span className="text-[14px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                  ShreyX Account
                </span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--sx-text-secondary)]">
                Switch ShreyX accounts without disconnecting device-level GitHub identities, local repositories, or MCP servers.
              </p>
            </div>

            {authState && authState.deviceAccounts.length > 0 && (
              <div className="space-y-1.5 pt-6">
                <div className="text-[11px] font-medium text-[var(--sx-text-muted)]">Accounts on this device</div>
                <div className="space-y-1">
                  {authState.deviceAccounts.slice(0, 5).map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => handleSelectKnownAccount(acc.email)}
                      className="flex w-full items-center gap-2 rounded-[var(--sx-radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--sx-hover)]"
                    >
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                        style={{ backgroundColor: acc.avatarColor }}
                      >
                        {acc.displayName.slice(0, 2).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium text-[var(--sx-text-primary)]">
                          {acc.displayName}
                        </span>
                        <span className="block truncate font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                          {acc.email}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="p-6 sm:p-8">{renderFormBody()}</div>
        </div>
      </div>
    );
  }

  // Dedicated Full-Window ShreyX Authentication Experience (unauthenticated gate)
  return (
    <div
      data-testid="shreyx-auth-screen"
      className="grid min-h-screen w-screen bg-[var(--sx-canvas)] text-[var(--sx-text-primary)] lg:grid-cols-[minmax(400px,43%)_1fr]"
    >
      {/* Left Architectural Brand & Security Rail */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-10 py-9 lg:flex xl:px-14 xl:py-12">
        {/* Subtle hairline engineering grid backdrop */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.035]"
          style={{
            backgroundImage:
              'linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)',
            backgroundSize: '44px 44px',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(520px 380px at 20% 18%, rgba(255, 255, 255, 0.035), transparent 70%)',
          }}
        />

        {/* Brand mark */}
        <div className="relative flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-[7px] bg-[var(--sx-cta-bg)] font-mono text-[12px] font-bold tracking-tighter text-[var(--sx-cta-fg)]">
            SX
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
            ShreyX Code
          </span>
        </div>

        {/* Core statement & architectural guarantees */}
        <div className="relative my-auto max-w-[420px] py-10">
          <h1 className="text-[30px] font-semibold leading-[1.18] tracking-tight text-[var(--sx-text-primary)] [text-wrap:balance] xl:text-[34px]">
            Autonomous software engineering, scoped to your account.
          </h1>
          <p className="mt-4 text-[14px] leading-relaxed text-[var(--sx-text-secondary)]">
            Sign in to unlock your repositories, multi-agent coding sessions, integrated terminal, and model router.
          </p>

          <div className="mt-9 divide-y divide-[var(--sx-border-subtle)] border-t border-[var(--sx-border-subtle)]">
            <div className="flex items-start gap-3.5 py-4">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
              <div>
                <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">
                  Verified session security
                </div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                  Server-verified rotating HttpOnly cookies, scrypt password hashing, and automatic session protection.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3.5 py-4">
              <FolderGit2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
              <div>
                <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">
                  Device connections stay intact
                </div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                  Authorized GitHub identities, local repositories, and device MCP configs persist safely across sign-outs.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3.5 py-4">
              <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
              <div>
                <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">
                  Full-stack autonomous execution
                </div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                  Live streaming responses, real tool verification, diff review, and model-agnostic provider routing.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Quiet unboxed footer metadata */}
        <div className="relative flex items-center gap-2 font-mono text-[11px] text-[var(--sx-text-muted)]">
          <span>ShreyX Platform</span>
          <span aria-hidden="true">·</span>
          <span>Account-protected workspace</span>
        </div>
      </aside>

      {/* Right Full-Height Authentication Stage */}
      <main className="flex min-h-screen flex-col justify-between px-5 py-6 sm:px-10 sm:py-10">
        {/* Mobile/Tablet brand header */}
        <div className="flex items-center justify-between lg:hidden">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--sx-cta-bg)] font-mono text-[11px] font-bold tracking-tighter text-[var(--sx-cta-fg)]">
              SX
            </span>
            <span className="text-[14.5px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              ShreyX Code
            </span>
          </div>
        </div>

        {/* Centered form container */}
        <div className="mx-auto my-auto w-full max-w-[410px] py-8 motion-safe:animate-[sxFadeUp_220ms_cubic-bezier(0.16,1,0.3,1)]">
          {renderFormBody()}
        </div>

        {/* Quiet footer note */}
        <footer className="mx-auto flex w-full max-w-[410px] items-center justify-between border-t border-[var(--sx-border-subtle)] pt-4 text-[11.5px] text-[var(--sx-text-muted)]">
          <span>Protected by server-side session auth</span>
          <span className="font-mono">ShreyX Code</span>
        </footer>
      </main>
    </div>
  );
};
