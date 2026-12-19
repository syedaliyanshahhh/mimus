import { createClient } from '@/src/db/server';
import { postSignInPath } from '@/src/server/auth/postSignInPath';
import { type EmailOtpType } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';
import { type NextRequest } from 'next/server';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const next = searchParams.get('next');

  const supabase = await createClient();

  // Sign-in itself happens on /sign-in with a password and emailed code;
  // this route is left for links: PKCE `code` (email change) and
  // admin-generated token_hash/type links (the staging smoke test).
  const { data, error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : tokenHash && type
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      : { data: { user: null }, error: new Error('Missing code or token_hash') };

  if (!error && data.user?.email) {
    redirect(await postSignInPath(supabase, data.user.id, next));
  }

  redirect('/sign-in?error=auth');
}
