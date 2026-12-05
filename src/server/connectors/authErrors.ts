import { createServiceClient } from '@/src/db/service';

// Error codes meaning the user revoked access or the grant expired: retrying
// can never succeed, only reconnecting can.
const REVOKED_CODES = new Set([
  'invalid_grant', // Google token endpoint, MSAL
  'interaction_required', // MSAL
  'token_revoked', // Slack
  'invalid_auth', // Slack
  'account_inactive', // Slack
]);

export function isRevokedAuthError(err: unknown): boolean {
  const e = err as
    | { errorCode?: string; data?: { error?: string }; response?: { data?: { error?: string } } }
    | undefined;
  return [e?.errorCode, e?.data?.error, e?.response?.data?.error].some(
    (code) => code !== undefined && REVOKED_CODES.has(code),
  );
}

// Flags the account so Settings shows "Reconnect" and the crons skip it.
export async function markNeedsReauthIfRevoked(
  err: unknown,
  connectedAccountId: string,
): Promise<void> {
  if (!isRevokedAuthError(err)) return;
  await createServiceClient()
    .from('connected_accounts')
    .update({ status: 'needs_reauth' })
    .eq('id', connectedAccountId)
    .throwOnError();
}
