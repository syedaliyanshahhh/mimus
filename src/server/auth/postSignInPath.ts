import { safeNextPath } from '@/src/server/http/safeNextPath';
import { hasAcceptedCurrentTerms } from '@/src/server/legal/termsAcceptance';
import { resolvePostSignIn } from '@/src/server/workspaces/resolvePostSignIn';
import type { SupabaseClient } from '@supabase/supabase-js';

// Where a just-signed-in user goes: an invitee to their invite, a member to
// where they were headed, a new user to /onboarding -- behind the clickwrap
// if they haven't accepted the current Terms yet.
export async function postSignInPath(
  supabase: SupabaseClient,
  userId: string,
  next: string | null | undefined,
): Promise<string> {
  const destination = await resolvePostSignIn({ userId, next: safeNextPath(next) });
  if (!(await hasAcceptedCurrentTerms(supabase, userId))) {
    return `/accept-terms?next=${encodeURIComponent(destination)}`;
  }
  return destination;
}
