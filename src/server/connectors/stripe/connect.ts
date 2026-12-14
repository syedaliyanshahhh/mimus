import { createServiceClient } from '@/src/db/service';
import { stripeGet } from '@/src/server/connectors/stripe/client';
import { exchangeCode } from '@/src/server/connectors/stripe/oauth';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';

// One install = one Stripe account = one connected_accounts row, keyed by
// its acct_ id. Private by default, like every connection: payment data is
// shared only on purpose.
export async function completeStripeConnection(params: {
  workspaceId: string;
  userId: string;
  code: string;
}): Promise<ConnectedAccountRow[]> {
  const tokens = await exchangeCode(params.code);
  const { ciphertext: access, keyVersion } = await encryptToken(tokens.accessToken);
  const { ciphertext: refresh } = await encryptToken(tokens.refreshToken);
  const secret = {
    encrypted_access_token: bufferToPgBytea(access),
    encrypted_refresh_token: bufferToPgBytea(refresh),
    key_version: keyVersion,
    updated_at: new Date().toISOString(),
  };

  const supabase = createServiceClient();

  // Reconnecting the same account (e.g. after needs_reauth) keeps its row,
  // visibility and synced data.
  const { data: existing } = await supabase
    .from('connected_accounts')
    .select('id')
    .eq('workspace_id', params.workspaceId)
    .eq('owner_user_id', params.userId)
    .eq('provider', 'stripe')
    .eq('external_account_id', tokens.stripeUserId)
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
        external_account_id: tokens.stripeUserId,
        provider_team_id: tokens.stripeUserId,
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
  const name = await stripeGet<{
    settings?: { dashboard?: { display_name?: string } };
    business_profile?: { name?: string };
  }>(accountId, '/v1/account')
    .then((a) => a.settings?.dashboard?.display_name || a.business_profile?.name || null)
    .catch(() => null);

  const { data: row } = await supabase
    .from('connected_accounts')
    .update({ status: 'connected', provider_team_name: name ?? tokens.stripeUserId })
    .eq('id', accountId)
    .select('*')
    .single()
    .throwOnError();

  return [row as ConnectedAccountRow];
}
