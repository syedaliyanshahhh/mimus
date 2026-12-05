import { qboGet } from '@/src/server/connectors/quickbooks/client';
import { decryptToken, pgByteaToBuffer } from '@/src/server/crypto/tokenVault';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeFixtureFactory,
  mockIntuit,
  REALM_ID,
  stubQuickbooksEnv,
  tokenResponse,
} from './fixtures';

const API = `https://sandbox-quickbooks.api.intuit.com/v3/company/${REALM_ID}`;
const HOURS_AGO = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

describe('qboGet', () => {
  const fx = makeFixtureFactory();
  beforeEach(stubQuickbooksEnv);
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('reads from the company’s sandbox API with the stored token and a pinned minorversion', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    const fetchSpy = mockIntuit((url) =>
      url.startsWith(`${API}/companyinfo/${REALM_ID}`)
        ? Response.json({ CompanyInfo: { CompanyName: 'Sandbox Co' } })
        : undefined,
    );

    const data = await qboGet<{ CompanyInfo: { CompanyName: string } }>(
      connectedAccountId,
      `/companyinfo/${REALM_ID}`,
    );

    expect(data.CompanyInfo.CompanyName).toBe('Sandbox Co');
    const [url, init] = fetchSpy.mock.calls.find(([u]) => String(u).startsWith(API))!;
    expect(new URL(String(url)).searchParams.get('minorversion')).toBe('75');
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer old-access');
    expect(new Headers(init!.headers).get('accept')).toBe('application/json');
  });

  it('refreshes an hour-old token first and stores the rotated pair', async () => {
    const { connectedAccountId } = await fx.makeAccount(HOURS_AGO(1));
    const fetchSpy = mockIntuit((url) => {
      if (url.includes('/tokens/bearer')) return tokenResponse('new-access', 'new-refresh');
      if (url.startsWith(API)) return Response.json({ ok: true });
    });

    await qboGet(connectedAccountId, `/companyinfo/${REALM_ID}`);

    const apiCall = fetchSpy.mock.calls.find(([url]) => String(url).startsWith(API))!;
    expect(new Headers(apiCall[1]!.headers).get('authorization')).toBe('Bearer new-access');
    const { data: secret } = await fx.supabase
      .from('connected_account_secrets')
      .select('encrypted_refresh_token, key_version')
      .eq('connected_account_id', connectedAccountId)
      .single()
      .throwOnError();
    await expect(
      decryptToken(pgByteaToBuffer(secret!.encrypted_refresh_token as string), secret!.key_version),
    ).resolves.toBe('new-refresh');
  });

  it('marks the company for reconnecting when Intuit refuses the refresh token', async () => {
    const { connectedAccountId } = await fx.makeAccount(HOURS_AGO(2));
    mockIntuit(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));

    await expect(qboGet(connectedAccountId, '/companyinfo/x')).rejects.toThrow(/invalid_grant/);

    const { data } = await fx.supabase
      .from('connected_accounts')
      .select('status')
      .eq('id', connectedAccountId)
      .single()
      .throwOnError();
    expect(data!.status).toBe('needs_reauth');
  });

  it('throws on an API error with Intuit’s trace id, not the response body', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    mockIntuit(
      () =>
        new Response('{"Fault":{"Error":[{"Detail":"customer PII here"}]}}', {
          status: 500,
          headers: { intuit_tid: 'tid-abc' },
        }),
    );

    const error = await qboGet<never>(connectedAccountId, '/query').catch((err: Error) => err);
    expect(error.message).toContain('500');
    expect(error.message).toContain('tid-abc');
    expect(error.message).not.toContain('PII');
  });
});
