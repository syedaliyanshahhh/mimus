import {
  completeStripeConnection,
  completeStripeKeyConnection,
} from '@/src/server/connectors/stripe/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeFixtureFactory,
  mockStripe,
  STRIPE_ACCOUNT_ID,
  stubStripeEnv,
  tokenResponse,
} from './fixtures';

describe('completeStripeConnection', () => {
  const fx = makeFixtureFactory();
  let accountResponse: () => Response;
  beforeEach(() => {
    stubStripeEnv();
    accountResponse = () =>
      Response.json({
        id: STRIPE_ACCOUNT_ID,
        settings: { dashboard: { display_name: 'Acme Payments' } },
      });
    mockStripe((url) => {
      if (url.pathname === '/v1/oauth/token') return tokenResponse('access-1', 'refresh-1');
      if (url.pathname === '/v1/account') return accountResponse();
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('creates one private payments row per Stripe account, with encrypted tokens', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();

    const [row] = await completeStripeConnection({ workspaceId, userId, code: 'ac_1' });

    expect(row).toMatchObject({
      provider: 'stripe',
      account_type: 'payments',
      visibility: 'private',
      external_account_id: STRIPE_ACCOUNT_ID,
      provider_team_id: STRIPE_ACCOUNT_ID,
      provider_team_name: 'Acme Payments',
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

  it('reconnecting the same Stripe account updates its row instead of adding another', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [first] = await completeStripeConnection({ workspaceId, userId, code: 'a' });
    const [second] = await completeStripeConnection({ workspaceId, userId, code: 'b' });
    expect(second.id).toBe(first.id);
  });

  it('falls back to the account id when the account name cannot be read', async () => {
    accountResponse = () => Response.json({ error: { message: 'nope' } }, { status: 403 });
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [row] = await completeStripeConnection({ workspaceId, userId, code: 'ac_1' });
    expect(row).toMatchObject({ status: 'connected', provider_team_name: STRIPE_ACCOUNT_ID });
  });
});

describe('completeStripeKeyConnection', () => {
  const fx = makeFixtureFactory();
  let calls: { path: string; auth: string | null }[];
  beforeEach(() => {
    stubStripeEnv();
    calls = [];
    mockStripe((url, init) => {
      calls.push({ path: url.pathname, auth: new Headers(init?.headers).get('authorization') });
      if (url.pathname === '/v1/balance') {
        return init && new Headers(init.headers).get('authorization') === 'Bearer rk_test_bad'
          ? Response.json({ error: { message: 'Invalid API Key' } }, { status: 401 })
          : Response.json({ object: 'balance', available: [], pending: [] });
      }
      if (url.pathname === '/v1/account') {
        return Response.json({ id: STRIPE_ACCOUNT_ID, business_profile: { name: 'Acme Co' } });
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('stores a pasted restricted key, encrypted, as a private payments connection', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();

    const [row] = await completeStripeKeyConnection({
      workspaceId,
      userId,
      apiKey: '  rk_test_good ',
    });

    expect(row).toMatchObject({
      provider: 'stripe',
      account_type: 'payments',
      visibility: 'private',
      external_account_id: STRIPE_ACCOUNT_ID,
      provider_team_name: 'Acme Co',
      status: 'connected',
    });
    expect(calls[0]).toEqual({ path: '/v1/balance', auth: 'Bearer rk_test_good' });
    const { data: secret } = await fx.supabase
      .from('connected_account_secrets')
      .select('encrypted_access_token, encrypted_refresh_token')
      .eq('connected_account_id', row.id)
      .single()
      .throwOnError();
    expect(secret!.encrypted_access_token).not.toContain('rk_test_good');
    expect(secret!.encrypted_refresh_token).toBeNull();
  });

  it('refuses something that is not a Stripe secret or restricted key', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeStripeKeyConnection({ workspaceId, userId, apiKey: 'pk_test_publishable' }),
    ).rejects.toThrow(/restricted key/);
    expect(calls).toEqual([]);
  });

  it('refuses a key Stripe rejects, without saving anything', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeStripeKeyConnection({ workspaceId, userId, apiKey: 'rk_test_bad' }),
    ).rejects.toThrow(/Stripe didn’t accept that key/);
    const { count } = await fx.supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId);
    expect(count).toBe(0);
  });
});
