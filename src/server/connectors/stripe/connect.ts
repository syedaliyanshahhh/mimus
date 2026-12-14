import { createServiceClient } from '@/src/db/service';
import { stripeGet } from '@/src/server/connectors/stripe/client';
import { exchangeCode } from '@/src/server/connectors/stripe/oauth';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';

// One install = one Stripe account = one connected_accounts row, keyed by
// its acct_ id. Private by default, like every connection: payment data is
// shared only on purpose.
// The Stripe App install path: OAuth tokens that refresh hourly.
export async function completeStripeConnection(params: {
  workspaceId: string;
  userId: string;
  code: string;
}): Promise<ConnectedAccountRow[]> {
  const tokens = await exchangeCode(params.code);
  return saveConnection(params, tokens.stripeUserId, tokens.accessToken, tokens.refreshToken);
}

// The quick path: a key pasted from the customer's own Stripe Dashboard,
// ideally a restricted key with read-only permissions. Stored like an
// access token with no refresh token, so it is used as is until removed.
export async function completeStripeKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
}): Promise<ConnectedAccountRow[]> {
  const apiKey = params.apiKey.trim();
  if (!/^(rk|sk)_(test|live)_\w+$/.test(apiKey)) {
    throw new Error('Paste a Stripe restricted key (rk_…) or secret key (sk_…).');
  }
  const get = (path: string) =>
    fetch(`https://api.stripe.com${path}`, { headers: { Authorization: `Bearer ${apiKey}` } });

  // Balance is the one read every Mimus feature needs; a key that can't
  // read it is wrong or missing permissions.
  if (!(await get('/v1/balance')).ok) {
    throw new Error(
      'Stripe didn’t accept that key. Check it, and that it can read Balance, Charges, Customers, Invoices, Subscriptions, Payouts and Events.',
    );
  }
  // A restricted key may not be allowed to read the account itself.
  const account = (await get('/v1/account')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as AccountInfo | null;
  return saveConnection(
    params,
    account?.id ?? 'stripe-api-key',
    apiKey,
    null,
    accountName(account),
  );
}

type AccountInfo = {
  id?: string;
  settings?: { dashboard?: { display_name?: string } };
  business_profile?: { name?: string };
};
const accountName = (a: AccountInfo | null) =>
  a?.settings?.dashboard?.display_name || a?.business_profile?.name || null;

// One Stripe account = one connected_accounts row, keyed by its acct_ id.
// Private by default, like every connection: payment data is shared only
// on purpose. Reconnecting (e.g. after needs_reauth) keeps the row,
// visibility and synced data.
async function saveConnection(
  params: { workspaceId: string; userId: string },
  stripeUserId: string,
  accessToken: string,
  refreshToken: string | null,
  knownName?: string | null,
): Promise<ConnectedAccountRow[]> {
  const { ciphertext: access, keyVersion } = await encryptToken(accessToken);
  const secret = {
    encrypted_access_token: bufferToPgBytea(access),
    encrypted_refresh_token: refreshToken
      ? bufferToPgBytea((await encryptToken(refreshToken)).ciphertext)
      : null,
    key_version: keyVersion,
    updated_at: new Date().toISOString(),
  };

  const supabase = createServiceClient();
  const { data: existing } = await supabase
    .from('connected_accounts')
    .select('id')
    .eq('workspace_id', params.workspaceId)
    .eq('owner_user_id', params.userId)
    .eq('provider', 'stripe')
    .eq('external_account_id', stripeUserId)
    .neq('status', 'disconnected')
    .limit(1)
    .maybeSingle()
    .throwOnError();

  let accountId: string;
  if (existing) {
    accountId = existing.id as string;
    await supabase
      .from('connected_account_secrets')
      .upsert({ connected_account_id: accountId, ...secret })
      .throwOnError();
  } else {
    const { data: account } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: params.workspaceId,
        owner_user_id: params.userId,
        provider: 'stripe',
        account_type: 'payments',
        visibility: 'private',
        external_account_id: stripeUserId,
        provider_team_id: stripeUserId,
      })
      .select('id')
      .single()
      .throwOnError();
    accountId = account!.id as string;
    await supabase
      .from('connected_account_secrets')
      .insert({ connected_account_id: accountId, ...secret })
      .throwOnError();
  }

  // The business name is what the connection card shows; it's cosmetic, so
  // a refused read falls back to the account id rather than failing the connect.
  const name =
    knownName !== undefined
      ? knownName
      : await stripeGet<AccountInfo>(accountId, '/v1/account')
          .then(accountName)
          .catch(() => null);

  const { data: row } = await supabase
    .from('connected_accounts')
    .update({ status: 'connected', provider_team_name: name ?? stripeUserId })
    .eq('id', accountId)
    .select('*')
    .single()
    .throwOnError();

  return [row as ConnectedAccountRow];
}
