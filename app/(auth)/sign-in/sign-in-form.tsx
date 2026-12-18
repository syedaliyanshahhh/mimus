'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { startTransition, useActionState, useEffect, useRef, useState } from 'react';
import { authStep, type AuthState, type Step } from './actions';

const RESEND_COOLDOWN_S = 60;

const COPY: Record<Step, { title: string; lead: string }> = {
  'sign-in': { title: 'Sign in', lead: 'Welcome back to Mimus.' },
  'sign-up': { title: 'Create your account', lead: 'We’ll email you a code to confirm it’s you.' },
  verify: { title: 'Check your email', lead: 'We sent a 6-digit code to' },
  reset: { title: 'Reset your password', lead: 'We’ll email you a code to set a new one.' },
  'reset-verify': { title: 'Check your email', lead: 'Enter the code we sent to' },
};

const SUBMIT: Record<Step, string> = {
  'sign-in': 'Sign in',
  'sign-up': 'Create account',
  verify: 'Verify email',
  reset: 'Send code',
  'reset-verify': 'Set password and sign in',
};

const input =
  'w-full rounded-md border border-line-muted bg-paper px-3 py-2.5 text-base text-ink focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none aria-invalid:border-danger sm:text-sm';
const primary =
  'min-h-11 w-full rounded-md bg-ink px-4 py-2.5 text-sm font-medium text-ink-foreground transition-colors hover:bg-ink/85 disabled:opacity-60';
const textLink =
  'font-medium text-ink underline underline-offset-2 hover:text-accent-strong disabled:text-ink-muted disabled:no-underline';

// ?mode= picks the first step, so the sign-up and reset entry points can be
// linked to and Back works between them.
export function SignInForm() {
  const params = useSearchParams();
  const mode = params.get('mode');
  const step: Step = mode === 'sign-up' || mode === 'reset' ? mode : 'sign-in';
  return <AuthFlow key={step} initialStep={step} next={params.get('next')} />;
}

function AuthFlow({ initialStep, next }: { initialStep: Step; next: string | null }) {
  const [state, dispatch, pending] = useActionState<AuthState, FormData>(authStep, {
    step: initialStep,
    email: '',
  });
  const submitRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const cooldownUntil = (state.sentAt ?? 0) + RESEND_COOLDOWN_S * 1000;
  // Clamped: sentAt is the server's clock, which may not match this one.
  const cooldown = Math.min(
    RESEND_COOLDOWN_S,
    Math.max(0, Math.ceil((cooldownUntil - now) / 1000)),
  );

  // Ticks the resend countdown.
  useEffect(() => {
    if (cooldownUntil <= now) return;
    const id = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(id);
  }, [cooldownUntil, now]);

  // Send focus to whichever field the error is about.
  useEffect(() => {
    if (state.field) document.getElementById(state.field)?.focus();
  }, [state]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const formData = new FormData(event.currentTarget, submitter);
    startTransition(() => dispatch(formData));
  }

  const hrefFor = (mode?: Step) => {
    const query = new URLSearchParams();
    if (mode) query.set('mode', mode);
    if (next) query.set('next', next);
    const qs = query.toString();
    return `/sign-in${qs ? `?${qs}` : ''}`;
  };

  const { step, email, error, field } = state;
  const errorFor = (name: AuthState['field']) => (field === name ? error : undefined);
  const verifying = step === 'verify' || step === 'reset-verify';

  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold text-ink">{COPY[step].title}</h1>
      <p className="mb-6 text-sm text-pretty text-ink-muted">
        {COPY[step].lead}
        {verifying && (
          <>
            {' '}
            <strong className="font-medium break-all text-ink">{email}</strong>.
          </>
        )}
      </p>

      {/* Keyed by step so each step mounts fresh and its first field takes focus. */}
      <form key={step} onSubmit={submit} className="flex flex-col gap-4">
        {next && <input type="hidden" name="next" value={next} />}
        {verifying && <input type="hidden" name="email" value={email} />}

        {!verifying && (
          <Field id="email" label="Email" error={errorFor('email')}>
            {(aria) => (
              <input
                {...aria}
                id="email"
                name="email"
                type="email"
                required
                autoFocus
                autoComplete={step === 'sign-in' ? 'username' : 'email'}
                defaultValue={email}
                className={input}
              />
            )}
          </Field>
        )}

        {verifying && (
          <Field
            id="code"
            label="6-digit code"
            error={errorFor('code')}
            hint={step === 'verify' ? 'It checks itself once all 6 digits are in.' : undefined}
          >
            {(aria) => (
              <input
                {...aria}
                // A new code was sent: start from an empty box.
                key={state.sentAt}
                id="code"
                name="code"
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                onChange={(event) => {
                  // Pasted codes often carry spaces or dashes: keep the digits.
                  const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
                  event.target.value = digits;
                  // Sign-up codes go straight in; the reset step still needs a password.
                  if (step === 'verify' && digits.length === 6 && !pending) {
                    const form = event.target.form;
                    queueMicrotask(() => form?.requestSubmit(submitRef.current));
                  }
                }}
                className={`${input} text-center font-mono text-xl tracking-[0.5em] sm:text-xl`}
              />
            )}
          </Field>
        )}

        {(step === 'sign-in' || step === 'sign-up' || step === 'reset-verify') && (
          <PasswordField
            label={step === 'reset-verify' ? 'New password' : 'Password'}
            isNew={step !== 'sign-in'}
            error={errorFor('password')}
            aside={
              step === 'sign-in' && (
                <Link href={hrefFor('reset')} className="text-sm text-ink-muted hover:text-ink">
                  Forgot password?
                </Link>
              )
            }
          />
        )}

        <button
          ref={submitRef}
          type="submit"
          name="intent"
          value={step}
          disabled={pending}
          aria-busy={pending}
          className={primary}
        >
          {pending ? 'One moment…' : SUBMIT[step]}
        </button>

        {verifying && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 text-sm text-ink-muted">
            <button
              type="submit"
              name="intent"
              value={step === 'verify' ? 'resend' : 'resend-reset'}
              formNoValidate
              disabled={pending || cooldown > 0}
              className={`min-h-11 ${textLink}`}
            >
              {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
            </button>
            <button
              type="submit"
              name="intent"
              value="change-email"
              formNoValidate
              disabled={pending}
              className={`min-h-11 ${textLink}`}
            >
              Use a different email
            </button>
          </div>
        )}

        {error && !field && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </form>

      <p className="mt-6 text-sm text-ink-muted">
        {step === 'sign-in' ? (
          <>
            New to Mimus?{' '}
            <Link href={hrefFor('sign-up')} className={textLink}>
              Create an account
            </Link>
          </>
        ) : (
          <>
            {step === 'sign-up' || step === 'verify'
              ? 'Already have an account?'
              : 'Remembered it?'}{' '}
            <Link href={hrefFor()} className={textLink}>
              Sign in
            </Link>
          </>
        )}
      </p>
    </>
  );
}

type Aria = { 'aria-describedby'?: string; 'aria-invalid': boolean };

function Field({
  id,
  label,
  hint,
  error,
  aside,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  aside?: React.ReactNode;
  children: (aria: Aria) => React.ReactNode;
}) {
  const describedBy = [hint && !error && `${id}-hint`, error && `${id}-error`]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {label}
        </label>
        {aside}
      </div>
      {children({ 'aria-describedby': describedBy || undefined, 'aria-invalid': Boolean(error) })}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-ink-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function PasswordField({
  label,
  isNew,
  error,
  aside,
}: {
  label: string;
  isNew: boolean;
  error?: string;
  aside?: React.ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      id="password"
      label={label}
      hint={isNew ? 'At least 8 characters.' : undefined}
      error={error}
      aside={aside}
    >
      {(aria) => (
        <div className="relative">
          <input
            {...aria}
            id="password"
            name="password"
            type={shown ? 'text' : 'password'}
            required
            minLength={isNew ? 8 : undefined}
            autoComplete={isNew ? 'new-password' : 'current-password'}
            className={`${input} pr-16`}
          />
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-label={shown ? 'Hide password' : 'Show password'}
            aria-pressed={shown}
            className="absolute inset-y-0 right-0 min-w-11 px-3 text-xs font-medium text-ink-muted hover:text-ink"
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        </div>
      )}
    </Field>
  );
}
