import { disconnectQuickbooksAccount } from '@/src/server/connectors/quickbooks/disconnect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockIntuit, stubQuickbooksEnv } from './fixtures';

describe('disconnectQuickbooksAccount', () => {
  const fx = makeFixtureFactory();
  beforeEach(stubQuickbooksEnv);
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function accountExists(id: string) {
    const { count } = await fx.supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('id', id);
    return count;
  }

  it('revokes the refresh token, then deletes the account and its synced data', async () => {
    const { workspaceId, connectedAccountId } = await fx.makeAccount();
    await fx.supabase
      .from('accounting_records')
      .insert({
        workspace_id: workspaceId,
        connected_account_id: connectedAccountId,
        entity: 'Invoice',
        provider_id: '1',
      })
      .throwOnError();
    const fetchSpy = mockIntuit((url) =>
      url.includes('/tokens/revoke') ? new Response(null, { status: 200 }) : undefined,
    );

    await disconnectQuickbooksAccount(connectedAccountId);

    const revoke = fetchSpy.mock.calls.find(([u]) => String(u).includes('/tokens/revoke'))!;
    expect(JSON.parse(String(revoke[1]!.body))).toEqual({ token: 'old-refresh' });
    expect(await accountExists(connectedAccountId)).toBe(0);
    const { count } = await fx.supabase
      .from('accounting_records')
      .select('id', { count: 'exact', head: true })
      .eq('connected_account_id', connectedAccountId);
    expect(count).toBe(0);
  });

  it('still deletes everything when Intuit’s revoke call fails', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    mockIntuit(() => new Response('down', { status: 503 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await disconnectQuickbooksAccount(connectedAccountId);

    expect(await accountExists(connectedAccountId)).toBe(0);
  });
});
