import { createServiceClient } from '@/src/db/service';
import {
  bufferToPgBytea,
  decryptToken,
  encryptToken,
  pgByteaToBuffer,
} from '@/src/server/crypto/tokenVault';

// Customers install Mimus's Stripe App, which asks only for the read
// permissions in stripe-app/stripe-app.json. (Connect OAuth would have to
// ask for read_write: read_only is reserved for legacy extensions.)
const AUTHORIZE_URL = 'https://marketplace.stripe.com/oauth/v2/authorize';
const TOKEN_URL = 'https://api.stripe.com/v1/oauth/token';

export interface ExchangedStripeTokens {
  accessToken: string;
  refreshToken: string;
  stripeUserId: string;
}

// Null (never throws) so importing this module works where Stripe isn't set
// up. The secret key is from the Stripe account the app is uploaded from, in
// the same mode as the install link. Its own variable, never billing's
// STRIPE_SECRET_KEY: the app may live in another account (e.g. a sandbox).
function createOAuthConfig() {
  const secretKey = process.env.STRIPE_APP_SECRET_KEY;
  const clientId = process.env.STRIPE_APP_CLIENT_ID;
  const redirectUri = process.env.STRIPE_APP_REDIRECT_URI;
  if (!secretKey || !clientId || !redirectUri) return null;
  return { secretKey, clientId, redirectUri };
}

export function isStripeConfigured(): boolean {
  return createOAuthConfig() !== null;
}

function requireOAuthConfig() {
  const config = createOAuthConfig();
  if (!config) {
    throw new Error(
      'Stripe App OAuth is not configured (missing STRIPE_APP_SECRET_KEY/STRIPE_APP_CLIENT_ID/STRIPE_APP_REDIRECT_URI)',
    );
  }
  return config;
}

export async function getAuthUrl(state: string): Promise<string> {
  const { clientId, redirectUri } = requireOAuthConfig();
  // Public links work only once the app is published; until then, a test
  // link copied from the app's External test tab (sandbox or test mode).
  const url = new URL(process.env.STRIPE_APP_INSTALL_URL || AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

// Carries Stripe's OAuth error code, so a revoked grant (invalid_grant) can
// be told apart from an outage (see authErrors.ts).
export class StripeTokenError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StripeTokenError';
  }
}

async function requestToken(body: Record<string, string>): Promise<ExchangedStripeTokens> {
  const { secretKey } = requireOAuthConfig();
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
  });
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    stripe_user_id?: string;
    error?: string | { code?: string; type?: string };
  };
  if (!response.ok || !data.access_token || !data.refresh_token || !data.stripe_user_id) {
    const code =
      (typeof data.error === 'string' ? data.error : data.error?.code) ?? String(response.status);
    throw new StripeTokenError(code, `Stripe token request failed: ${code}`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    stripeUserId: data.stripe_user_id,
  };
}

export async function exchangeCode(code: string): Promise<ExchangedStripeTokens> {
  return requestToken({ grant_type: 'authorization_code', code });
}

// Access tokens last an hour; the refresh token rotates on every refresh
// and the old one stops working, so both are always rewritten.
export async function refreshAndStoreTokens(connectedAccountId: string): Promise<void> {
  const supabase = createServiceClient();
  const { data: secret, error } = await supabase
    .from('connected_account_secrets')
    .select('encrypted_refresh_token, key_version')
    .eq('connected_account_id', connectedAccountId)
    .single();
  if (error) throw error;
  if (!secret.encrypted_refresh_token) {
    // A pasted API key (connect.ts) has no refresh token and never expires:
    // mark it fresh so it is used as is.
    await supabase
      .from('connected_account_secrets')
      .update({ updated_at: new Date().toISOString() })
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    return;
  }
  if (secret.key_version == null) {
    throw new Error(`No stored key version for connected account ${connectedAccountId}`);
  }

  const refreshed = await requestToken({
    grant_type: 'refresh_token',
    refresh_token: await decryptToken(
      pgByteaToBuffer(secret.encrypted_refresh_token as string),
      secret.key_version,
    ),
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
