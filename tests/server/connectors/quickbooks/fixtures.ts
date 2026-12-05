import { createServiceClient } from '@/src/db/service';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

export const REALM_ID = '9130350000000001';

export function stubQuickbooksEnv() {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  vi.stubEnv('QUICKBOOKS_CLIENT_ID', 'qb-client-id');
  vi.stubEnv('QUICKBOOKS_CLIENT_SECRET', 'qb-client-secret');
  vi.stubEnv(
    'QUICKBOOKS_OAUTH_REDIRECT_URI',
    'http://localhost:3000/api/connectors/quickbooks/callback',
  );
  vi.stubEnv('QUICKBOOKS_ENVIRONMENT', 'sandbox');
}

// Intuit's endpoints are stubbed; everything else (local Supabase) is real.
export function mockIntuit(handler: (url: string, init?: RequestInit) => Response | undefined) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('intuit.com')) {
      const response = handler(url, init);
      if (!response) throw new Error(`unexpected Intuit call: ${url}`);
      return response;
    }
    return realFetch(input, init);
  });
}

export function makeFixtureFactory() {
  const supabase = createServiceClient();
  const createdUserIds: string[] = [];

  async function makeWorkspaceUser() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'QuickBooks test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'QuickBooks test ws' })
      .select('id')
      .single()
      .throwOnError();
    const userId = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id: userId,
      email: `quickbooks-${userId}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    createdUserIds.push(userId);
    return { workspaceId: workspace!.id as string, userId };
  }

  async function makeAccount(tokensStoredAt = new Date().toISOString(), realmId = REALM_ID) {
    const { workspaceId, userId } = await makeWorkspaceUser();
    const { data: account } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: workspaceId,
        owner_user_id: userId,
        provider: 'quickbooks',
        account_type: 'accounting',
        external_account_id: realmId,
        provider_team_id: realmId,
      })
      .select('id')
      .single()
      .throwOnError();
    const { ciphertext: access, keyVersion } = await encryptToken('old-access');
    const { ciphertext: refresh } = await encryptToken('old-refresh');
    await supabase
      .from('connected_account_secrets')
      .insert({
        connected_account_id: account!.id,
        encrypted_access_token: bufferToPgBytea(access),
        encrypted_refresh_token: bufferToPgBytea(refresh),
        key_version: keyVersion,
        updated_at: tokensStoredAt,
      })
      .throwOnError();
    return { workspaceId, userId, connectedAccountId: account!.id as string };
  }

  async function cleanup() {
    await Promise.all(createdUserIds.map((id) => supabase.auth.admin.deleteUser(id)));
    createdUserIds.length = 0;
  }

  return { supabase, makeWorkspaceUser, makeAccount, cleanup };
}

export const tokenResponse = (access: string, refresh: string) =>
  Response.json({
    access_token: access,
    refresh_token: refresh,
    expires_in: 3600,
    x_refresh_token_expires_in: 8726400,
    token_type: 'bearer',
  });
