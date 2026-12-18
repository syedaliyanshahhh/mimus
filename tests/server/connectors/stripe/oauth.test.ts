import { stripeGet } from '@/src/server/connectors/stripe/client';
import { exchangeCode, getAuthUrl, StripeTokenError } from '@/src/server/connectors/stripe/oauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockStripe, stubStripeEnv, tokenResponse } from './fixtures';

const BASIC = `Basic ${Buffer.from('sk_test_platform:').toString('base64')}`;

describe('stripe app oauth', () => {
  const fx = makeFixtureFactory();
  beforeEach(stubStripeEnv);
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('sends the user to the Stripe App install page with our client id', async () => {
    const url = new URL(await getAuthUrl('state-123'));
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://marketplace.stripe.com/oauth/v2/authorize',
    );
    expect(url.searchParams.get('client_id')).toBe('ca_test_app');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/connectors/stripe/callback',
    );
  });

  it('starts from the copied test install link when one is set', async () => {
    // Stripe's public link works only once the app is published; test links
    // are copied from the Dashboard's External test tab.
    vi.stubEnv(
      'STRIPE_APP_INSTALL_URL',
      'https://marketplace.stripe.com/oauth/v2/chnlink_test123/authorize?client_id=ca_test_app',
    );
    const url = new URL(await getAuthUrl('state-123'));
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://marketplace.stripe.com/oauth/v2/chnlink_test123/authorize',
    );
    expect(url.searchParams.get('client_id')).toBe('ca_test_app');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/connectors/stripe/callback',
    );
  });

  it('throws a clear error when the Stripe App is not configured', async () => {
    vi.stubEnv('STRIPE_APP_CLIENT_ID', '');
    await expect(getAuthUrl('s')).rejects.toThrow(/Stripe App OAuth is not configured/);
  });

  it('is not configured by the billing key alone', async () => {
    vi.stubEnv('STRIPE_APP_SECRET_KEY', '');
    await expect(getAuthUrl('s')).rejects.toThrow(/Stripe App OAuth is not configured/);
  });

  it('exchanges a code with the platform secret key as basic auth', async () => {
    const fetchSpy = mockStripe((url) =>
      url.href === 'https://api.stripe.com/v1/oauth/token'
        ? tokenResponse('access-1', 'refresh-1')
        : undefined,
    );

    await expect(exchangeCode('ac_1')).resolves.toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      stripeUserId: 'acct_1TestMerchant',
    });
    const init = fetchSpy.mock.calls[0][1]!;
    expect(new Headers(init.headers).get('authorization')).toBe(BASIC);
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('ac_1');
  });

  it('carries Stripe’s error code on a refused token request', async () => {
    mockStripe(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    const error = await exchangeCode('bad').catch((err) => err);
    expect(error).toBeInstanceOf(StripeTokenError);
    expect(error.code).toBe('invalid_grant');
  });

  it('refreshes an hour-old token, stores the rotated pair, and calls the API with it', async () => {
    const { connectedAccountId } = await fx.makeAccount({
      tokensStoredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    const fetchSpy = mockStripe((url, init) => {
      if (url.pathname === '/v1/oauth/token') {
        expect(new URLSearchParams(String(init!.body)).get('refresh_token')).toBe('old-refresh');
        return tokenResponse('new-access', 'new-refresh');
      }
      if (url.pathname === '/v1/balance') return Response.json({ object: 'balance' });
    });

    await stripeGet(connectedAccountId, '/v1/balance');

    const apiCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('/v1/balance'))!;
    expect(new Headers(apiCall[1]!.headers).get('authorization')).toBe('Bearer new-access');
  });

  it('a revoked refresh token flags the account for reconnecting', async () => {
    const { connectedAccountId } = await fx.makeAccount({
      tokensStoredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    mockStripe(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));

    await expect(stripeGet(connectedAccountId, '/v1/balance')).rejects.toThrow();

    const { data } = await fx.supabase
      .from('connected_accounts')
      .select('status')
      .eq('id', connectedAccountId)
      .single()
      .throwOnError();
    expect(data!.status).toBe('needs_reauth');
  });

  it('pages through a list with starting_after', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    const { stripeList } = await import('@/src/server/connectors/stripe/client');
    const seen: (string | null)[] = [];
    mockStripe((url) => {
      seen.push(url.searchParams.get('starting_after'));
      return url.searchParams.get('starting_after')
        ? Response.json({ data: [{ id: 'cus_2' }], has_more: false })
        : Response.json({ data: [{ id: 'cus_1' }], has_more: true });
    });

    const pages: string[] = [];
    for await (const page of stripeList<{ id: string }>(connectedAccountId, '/v1/customers')) {
      pages.push(...page.map((row) => row.id));
    }
    expect(pages).toEqual(['cus_1', 'cus_2']);
    expect(seen).toEqual([null, 'cus_1']);
  });

  it('a pasted API key never refreshes: an old one is used as is', async () => {
    const { connectedAccountId } = await fx.makeAccount({
      tokensStoredAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    });
    await fx.supabase
      .from('connected_account_secrets')
      .update({ encrypted_refresh_token: null })
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    const fetchSpy = mockStripe((url) =>
      url.pathname === '/v1/balance' ? Response.json({ object: 'balance' }) : undefined,
    );

    await stripeGet(connectedAccountId, '/v1/balance');

    // No token refresh at Stripe: the one Stripe call is the API read itself.
    const stripeCalls = fetchSpy.mock.calls.filter(([u]) =>
      new URL(String(u)).hostname.endsWith('stripe.com'),
    );
    expect(stripeCalls.map(([u]) => new URL(String(u)).pathname)).toEqual(['/v1/balance']);
    expect(new Headers(stripeCalls[0][1]!.headers).get('authorization')).toBe('Bearer old-access');
  });
});
