import { createServiceClient } from '@/src/db/service';
import { qboGet } from '@/src/server/connectors/quickbooks/client';
import { exchangeCode } from '@/src/server/connectors/quickbooks/oauth';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';

// One grant = one QuickBooks company = one connected_accounts row, keyed by
// its realmId (external_account_id and provider_team_id). Private by default,
// like every connection: finance data is shared only on purpose.
export async function completeQuickbooksConnection(params: {
  workspaceId: string;
  userId: string;
  code: string;
  realmId: string;
}): Promise<ConnectedAccountRow[]> {
  if (!params.realmId) throw new Error('QuickBooks callback is missing realmId');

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

  // Reconnecting the same company (e.g. after needs_reauth) keeps its row,
  // visibility and synced data.
  const { data: existing } = await supabase
    .from('connected_accounts')
    .select('id')
    .eq('workspace_id', params.workspaceId)
    .eq('owner_user_id', params.userId)
    .eq('provider', 'quickbooks')
    .eq('external_account_id', params.realmId)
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
        provider: 'quickbooks',
        account_type: 'accounting',
        visibility: 'private',
        external_account_id: params.realmId,
        provider_team_id: params.realmId,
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

  // The company name is what the connection card shows.
  const { CompanyInfo } = await qboGet<{ CompanyInfo: { CompanyName?: string } }>(
    accountId,
    `/companyinfo/${params.realmId}`,
  );
  const { data: row } = await supabase
    .from('connected_accounts')
    .update({ status: 'connected', provider_team_name: CompanyInfo.CompanyName ?? null })
    .eq('id', accountId)
    .select('*')
    .single()
    .throwOnError();

  return [row as ConnectedAccountRow];
}
