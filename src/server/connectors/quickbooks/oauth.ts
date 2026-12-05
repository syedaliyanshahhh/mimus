import { createServiceClient } from '@/src/db/service';
import {
  bufferToPgBytea,
  decryptToken,
  encryptToken,
  pgByteaToBuffer,
} from '@/src/server/crypto/tokenVault';

// The only data scope. Intuit has no read-only variant, so read-only is
// enforced by client.ts, which can only make GET calls.
const SCOPE = 'com.intuit.quickbooks.accounting';

// From https://developer.api.intuit.com/.well-known/openid_configuration --
// the same for sandbox and production; only the API host differs.
const AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';

export interface ExchangedQuickbooksTokens {
  accessToken: string;
  refreshToken: string;
}

// Null (never throws) so importing this module works where QuickBooks isn't set up.
function createOAuthConfig() {
  const clientId = process.env.QUICKBOOKS_CLIENT_ID;
  const clientSecret = process.env.QUICKBOOKS_CLIENT_SECRET;
  const redirectUri = process.env.QUICKBOOKS_OAUTH_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
}

export function isQuickbooksConfigured(): boolean {
  return createOAuthConfig() !== null;
}

function requireOAuthConfig() {
  const config = createOAuthConfig();
  if (!config) {
    throw new Error(
      'QuickBooks OAuth is not configured (missing QUICKBOOKS_CLIENT_ID/_CLIENT_SECRET/_OAUTH_REDIRECT_URI)',
    );
  }
  return config;
}

function basicAuth(): string {
  const { clientId, clientSecret } = requireOAuthConfig();
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

export async function getAuthUrl(state: string): Promise<string> {
  const { clientId, redirectUri } = requireOAuthConfig();
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

// Carries Intuit's OAuth error code, so a revoked grant (invalid_grant) can
// be told apart from an outage (see authErrors.ts).
export class QuickbooksTokenError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QuickbooksTokenError';
  }
}

async function requestToken(body: Record<string, string>): Promise<ExchangedQuickbooksTokens> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(),
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
  });
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
  };
  if (!response.ok || !data.access_token || !data.refresh_token) {
    const code = data.error ?? String(response.status);
    throw new QuickbooksTokenError(code, `QuickBooks token request failed: ${code}`);
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
}

export async function exchangeCode(code: string): Promise<ExchangedQuickbooksTokens> {
  const { redirectUri } = requireOAuthConfig();
  return requestToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
}

// Intuit rotates the refresh token (about daily) and the old one stops
// working, so both tokens are always rewritten.
export async function refreshAndStoreTokens(connectedAccountId: string): Promise<void> {
  const supabase = createServiceClient();
  const { data: secret, error } = await supabase
    .from('connected_account_secrets')
    .select('encrypted_refresh_token, key_version')
    .eq('connected_account_id', connectedAccountId)
    .single();
  if (error) throw error;
  if (!secret.encrypted_refresh_token || secret.key_version == null) {
    throw new Error(`No stored refresh token for connected account ${connectedAccountId}`);
  }

  const refreshToken = await decryptToken(
    pgByteaToBuffer(secret.encrypted_refresh_token as string),
    secret.key_version,
  );
  const refreshed = await requestToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  const { ciphertext: access, keyVersion } = await encryptToken(refreshed.accessToken);
  const { ciphertext: refresh } = await encryptToken(refreshed.refreshToken);
  await supabase
    .from('connected_account_secrets')
    .update({
      encrypted_access_token: bufferToPgBytea(access),
      encrypted_refresh_token: bufferToPgBytea(refresh),
      key_version: keyVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('connected_account_id', connectedAccountId)
    .throwOnError();
}

// Revoking the refresh token ends the whole grant.
export async function revokeToken(token: string): Promise<void> {
  const response = await fetch(REVOKE_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error(`QuickBooks token revoke failed: ${response.status}`);
}
