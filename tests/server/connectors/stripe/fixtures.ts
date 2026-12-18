import { createServiceClient } from '@/src/db/service';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

export const STRIPE_ACCOUNT_ID = 'acct_1TestMerchant';

export function stubStripeEnv() {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  vi.stubEnv('STRIPE_APP_SECRET_KEY', 'sk_test_platform');
  // Mimus's own billing key: the connector must never use it.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_billing');
  vi.stubEnv('STRIPE_APP_CLIENT_ID', 'ca_test_app');
  vi.stubEnv('STRIPE_APP_REDIRECT_URI', 'http://localhost:3000/api/connectors/stripe/callback');
}

// Stripe's endpoints are stubbed; everything else (local Supabase) is real.
export function mockStripe(handler: (url: URL, init?: RequestInit) => Response | undefined) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname.endsWith('stripe.com')) {
      const response = handler(url, init);
      if (!response) throw new Error(`unexpected Stripe call: ${url}`);
      return response;
    }
    return realFetch(input, init);
  });
}

export const tokenResponse = (access: string, refresh: string) =>
  Response.json({
    access_token: access,
    refresh_token: refresh,
    stripe_user_id: STRIPE_ACCOUNT_ID,
    livemode: false,
    scope: 'stripe_apps',
    token_type: 'bearer',
  });

export const list = (data: unknown[], hasMore = false) =>
  Response.json({ object: 'list', data, has_more: hasMore });

export function makeFixtureFactory() {
  const supabase = createServiceClient();
  const createdUserIds: string[] = [];

  async function makeWorkspaceUser() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Stripe test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Stripe test ws' })
      .select('id')
      .single()
      .throwOnError();
    const userId = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id: userId,
      email: `stripe-${userId}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    createdUserIds.push(userId);
    return { workspaceId: workspace!.id as string, userId };
  }

  async function makeAccount({
    tokensStoredAt = new Date().toISOString(),
    lastSyncedAt = null as string | null,
  } = {}) {
    const { workspaceId, userId } = await makeWorkspaceUser();
    const { data: account } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: workspaceId,
        owner_user_id: userId,
        provider: 'stripe',
        account_type: 'payments',
        external_account_id: STRIPE_ACCOUNT_ID,
        provider_team_id: STRIPE_ACCOUNT_ID,
        last_synced_at: lastSyncedAt,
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
