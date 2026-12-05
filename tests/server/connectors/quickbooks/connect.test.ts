import { completeQuickbooksConnection } from '@/src/server/connectors/quickbooks/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeFixtureFactory,
  mockIntuit,
  REALM_ID,
  stubQuickbooksEnv,
  tokenResponse,
} from './fixtures';

describe('completeQuickbooksConnection', () => {
  const fx = makeFixtureFactory();
  beforeEach(() => {
    stubQuickbooksEnv();
    mockIntuit((url) => {
      if (url.includes('/tokens/bearer')) return tokenResponse('access-1', 'refresh-1');
      if (url.includes(`/companyinfo/${REALM_ID}`)) {
        return Response.json({ CompanyInfo: { CompanyName: 'Sandbox Co' } });
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('creates one private accounting row per QuickBooks company, with encrypted tokens', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();

    const [row] = await completeQuickbooksConnection({
      workspaceId,
      userId,
      code: 'code-1',
      realmId: REALM_ID,
    });

    expect(row).toMatchObject({
      provider: 'quickbooks',
      account_type: 'accounting',
      visibility: 'private',
      external_account_id: REALM_ID,
      provider_team_id: REALM_ID,
      provider_team_name: 'Sandbox Co',
      status: 'connected',
    });
    const { data: secret } = await fx.supabase
      .from('connected_account_secrets')
      .select('encrypted_access_token, encrypted_refresh_token')
      .eq('connected_account_id', row.id)
      .single()
      .throwOnError();
    expect(secret!.encrypted_access_token).not.toContain('access-1');
    expect(secret!.encrypted_refresh_token).toBeTruthy();
  });

  it('reconnecting the same company updates its row instead of adding another', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const params = { workspaceId, userId, code: 'c', realmId: REALM_ID };
    const [first] = await completeQuickbooksConnection(params);
    await fx.supabase
      .from('connected_accounts')
      .update({ status: 'needs_reauth' })
      .eq('id', first.id)
      .throwOnError();

    const [second] = await completeQuickbooksConnection(params);

    expect(second.id).toBe(first.id);
    expect(second.status).toBe('connected');
  });

  it('rejects a callback without a realmId', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeQuickbooksConnection({ workspaceId, userId, code: 'c', realmId: '' }),
    ).rejects.toThrow(/realmId/);
  });
});
