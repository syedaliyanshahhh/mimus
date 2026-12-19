import { createServiceClient } from '@/src/db/service';
import { markNeedsReauthIfRevoked } from '@/src/server/connectors/authErrors';
import { decryptToken, pgByteaToBuffer } from '@/src/server/crypto/tokenVault';

export async function readStoredAccessToken(connectedAccountId: string) {
  const { data: secret, error } = await createServiceClient()
    .from('connected_account_secrets')
    .select('encrypted_access_token, key_version, updated_at')
    .eq('connected_account_id', connectedAccountId)
    .single();
  if (error) throw error;
  if (!secret.encrypted_access_token || secret.key_version == null) {
    throw new Error(`No stored credentials for connected account ${connectedAccountId}`);
  }

  const accessToken = await decryptToken(
    pgByteaToBuffer(secret.encrypted_access_token as string),
    secret.key_version,
  );
  return { accessToken, storedAt: secret.updated_at as string };
}

// The access token to call a provider with, refreshed first once it's older
// than refreshAfterMs. For providers that rotate the refresh token on every
// use (Calendly, QuickBooks). connected_account_secrets.updated_at is when the
// current pair was issued: connect, reconnect and refresh all rewrite it.
export async function getValidAccessToken(
  connectedAccountId: string,
  {
    refreshAfterMs,
    refresh,
  }: { refreshAfterMs: number; refresh: (connectedAccountId: string) => Promise<void> },
): Promise<string> {
  const stored = await readStoredAccessToken(connectedAccountId);
  if (Date.now() - new Date(stored.storedAt).getTime() < refreshAfterMs) {
    return stored.accessToken;
  }

  try {
    await refresh(connectedAccountId);
  } catch (err) {
    // The refresh token rotates on every use, so when two runs refresh at
    // once (a webhook landing mid-poll), the slower one is refused -- after
    // the faster one stored a working pair.
    const latest = await readStoredAccessToken(connectedAccountId);
    if (latest.storedAt !== stored.storedAt) {
      return latest.accessToken;
    }
    // A refused refresh token means the grant is gone: only reconnecting fixes it.
    await markNeedsReauthIfRevoked(err, connectedAccountId);
    throw err;
  }

  return (await readStoredAccessToken(connectedAccountId)).accessToken;
}
