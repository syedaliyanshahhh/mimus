'use server';

import { createClient } from '@/src/db/server';
import { postSignInPath } from '@/src/server/auth/postSignInPath';
import type { AuthError } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';

export type Step = 'sign-in' | 'sign-up' | 'verify' | 'reset' | 'reset-verify';

export type AuthState = {
  step: Step;
  email: string;
  error?: string;
  field?: 'email' | 'password' | 'code';
  // When a code was last emailed: drives the resend cooldown.
  sentAt?: number;
};

const MIN_PASSWORD = 8;
const BAD_CODE = 'That code is wrong or has expired. Check your latest email or send a new code.';

function message(error: AuthError): string {
  switch (error.code) {
    case 'invalid_credentials':
      return 'Incorrect email or password.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many attempts. Wait a minute and try again.';
    case 'weak_password':
      return `Use at least ${MIN_PASSWORD} characters.`;
    default:
      return error.message;
  }
}

// One action for every step of /sign-in, picked by the submit button's
// `intent`. Success either moves to the next step or redirects into the app
// the same way the email-link callback does.
export async function authStep(prev: AuthState, formData: FormData): Promise<AuthState> {
  const result = await runStep(prev, formData);
  // An error on the code step mustn't reset the resend countdown.
  return result.step === prev.step && !result.sentAt ? { ...result, sentAt: prev.sentAt } : result;
}

async function runStep(prev: AuthState, formData: FormData): Promise<AuthState> {
  const intent = formData.get('intent')?.toString();
  const email = (formData.get('email')?.toString() ?? prev.email).trim().toLowerCase();
  const password = formData.get('password')?.toString() ?? '';
  const code = (formData.get('code')?.toString() ?? '').replace(/\D/g, '');
  const next = formData.get('next')?.toString();
  const supabase = await createClient();

  const tooShort = password.length < MIN_PASSWORD;
  let userId: string | undefined;

  switch (intent) {
    case 'sign-in': {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error?.code === 'email_not_confirmed') {
        // Signed up but never entered the code: send a fresh one.
        await supabase.auth.resend({ type: 'signup', email });
        return { step: 'verify', email, sentAt: Date.now() };
      }
      if (error) return { step: 'sign-in', email, error: message(error), field: 'password' };
      userId = data.user.id;
      break;
    }

    case 'sign-up': {
      if (tooShort) {
        return {
          step: 'sign-up',
          email,
          error: message({ code: 'weak_password' } as AuthError),
          field: 'password',
        };
      }
      const { data, error } = await supabase.auth.signUp({ email, password });
      // An already-registered address comes back either as this error or, with
      // enumeration protection on, as a user with no identities and no email.
      if (error?.code === 'user_already_exists' || data.user?.identities?.length === 0) {
        return {
          step: 'sign-up',
          email,
          error:
            'This email already has an account. Sign in, or reset your password if you never set one.',
          field: 'email',
        };
      }
      if (error) {
        return {
          step: 'sign-up',
          email,
          error: message(error),
          field: error.code === 'weak_password' ? 'password' : 'email',
        };
      }
      return { step: 'verify', email, sentAt: Date.now() };
    }

    case 'verify': {
      const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
      if (error || !data.user) return { step: 'verify', email, error: BAD_CODE, field: 'code' };
      userId = data.user.id;
      break;
    }

    case 'resend': {
      const { error } = await supabase.auth.resend({ type: 'signup', email });
      if (error) return { step: 'verify', email, error: message(error), field: 'code' };
      return { step: 'verify', email, sentAt: Date.now() };
    }

    case 'reset':
    case 'resend-reset': {
      const step = intent === 'reset' ? 'reset' : 'reset-verify';
      const { error } = await supabase.auth.resetPasswordForEmail(email);
      if (error) return { step, email, error: message(error), field: 'email' };
      return { step: 'reset-verify', email, sentAt: Date.now() };
    }

    case 'reset-verify': {
      // Checked before the code is spent: a verified code can't be reused.
      if (tooShort) {
        return {
          step: 'reset-verify',
          email,
          error: message({ code: 'weak_password' } as AuthError),
          field: 'password',
        };
      }
      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token: code,
        type: 'recovery',
      });
      if (error || !data.user)
        return { step: 'reset-verify', email, error: BAD_CODE, field: 'code' };
      const { error: updateError } = await supabase.auth.updateUser({ password });
      // Re-entering the current password still signs them in.
      if (updateError && updateError.code !== 'same_password') {
        return { step: 'reset-verify', email, error: message(updateError), field: 'password' };
      }
      userId = data.user.id;
      break;
    }

    case 'change-email':
      return { step: prev.step === 'reset-verify' ? 'reset' : 'sign-up', email };

    default:
      return { ...prev, error: 'Something went wrong. Reload the page and try again.' };
  }

  redirect(await postSignInPath(supabase, userId, next));
}
