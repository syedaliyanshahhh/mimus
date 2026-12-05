import {
  exchangeCode,
  getAuthUrl,
  QuickbooksTokenError,
  revokeToken,
} from '@/src/server/connectors/quickbooks/oauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockIntuit, stubQuickbooksEnv, tokenResponse } from './fixtures';

const BASIC = `Basic ${Buffer.from('qb-client-id:qb-client-secret').toString('base64')}`;

describe('quickbooks oauth', () => {
  beforeEach(stubQuickbooksEnv);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('asks for the accounting scope only, at Intuit’s authorize endpoint', async () => {
    const url = new URL(await getAuthUrl('state-123'));
    expect(`${url.origin}${url.pathname}`).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(url.searchParams.get('scope')).toBe('com.intuit.quickbooks.accounting');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/connectors/quickbooks/callback',
    );
  });

  it('throws a clear error when QuickBooks OAuth is not configured', async () => {
    vi.stubEnv('QUICKBOOKS_CLIENT_ID', '');
    await expect(getAuthUrl('s')).rejects.toThrow(/QuickBooks OAuth is not configured/);
  });

  it('exchanges a code with HTTP Basic client auth', async () => {
    const fetchSpy = mockIntuit((url) =>
      url === 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'
        ? tokenResponse('access-1', 'refresh-1')
        : undefined,
    );

    await expect(exchangeCode('code-1')).resolves.toMatchObject({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });

    const init = fetchSpy.mock.calls[0][1]!;
    expect(new Headers(init.headers).get('authorization')).toBe(BASIC);
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('code-1');
  });

  it('carries Intuit’s error code on a refused token request', async () => {
    mockIntuit(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    const error = await exchangeCode('bad').catch((err) => err);
    expect(error).toBeInstanceOf(QuickbooksTokenError);
    expect(error.code).toBe('invalid_grant');
  });

  it('revokes a token at Intuit’s revocation endpoint', async () => {
    const fetchSpy = mockIntuit((url) =>
      url === 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke'
        ? new Response(null, { status: 200 })
        : undefined,
    );
    await revokeToken('refresh-1');
    const init = fetchSpy.mock.calls[0][1]!;
    expect(new Headers(init.headers).get('authorization')).toBe(BASIC);
    expect(JSON.parse(String(init.body))).toEqual({ token: 'refresh-1' });
  });
});
