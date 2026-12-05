import {
  parseQuickbooksWebhook,
  syncQuickbooksRealms,
} from '@/src/server/connectors/quickbooks/webhook';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockIntuit, REALM_ID, stubQuickbooksEnv } from './fixtures';

const TOKEN = 'verifier-token';
const sign = (body: string) => createHmac('sha256', TOKEN).update(body).digest('base64');

function request(body: unknown, signature?: string) {
  const raw = JSON.stringify(body);
  return new Request('https://app.example.com/api/webhooks/quickbooks', {
    method: 'POST',
    headers: { 'intuit-signature': signature ?? sign(raw) },
    body: raw,
  });
}

const cloudEvent = (realm: string, entityId: string) => ({
  specversion: '1.0',
  id: `evt-${realm}-${entityId}`,
  source: 'intuit.dsnBgbseACLLRZNxo2dfc4evmEJdxde58xeeYcZliOU=',
  type: 'qbo.invoice.updated.v1',
  datacontenttype: 'application/json',
  time: '2026-12-05T11:59:00Z',
  intuitentityid: entityId,
  intuitaccountid: realm,
  data: {},
});

describe('quickbooks webhook', () => {
  const fx = makeFixtureFactory();
  beforeEach(() => {
    stubQuickbooksEnv();
    vi.stubEnv('QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN', TOKEN);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('rejects a body whose signature does not match', async () => {
    await expect(
      parseQuickbooksWebhook(request([cloudEvent(REALM_ID, '1')], 'bad')),
    ).resolves.toBeNull();
  });

  it('refuses everything when the verifier token is not configured', async () => {
    vi.stubEnv('QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN', '');
    await expect(parseQuickbooksWebhook(request([cloudEvent(REALM_ID, '1')]))).rejects.toThrow(
      /QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN/,
    );
  });

  it('returns each company named in a CloudEvents batch once', async () => {
    const realms = await parseQuickbooksWebhook(
      request([cloudEvent('111', '1'), cloudEvent('222', '2'), cloudEvent('111', '3')]),
    );
    expect(realms).toEqual(['111', '222']);
  });

  it('syncs changes for connected accounts of those companies only', async () => {
    // Its own realm: the lookup is global, and other files' accounts share REALM_ID.
    const realm = `realm-${Date.now()}`;
    const { connectedAccountId } = await fx.makeAccount(undefined, realm);
    await fx.supabase
      .from('connected_accounts')
      .update({
        last_synced_at: new Date().toISOString(),
        backfill_completed_at: new Date().toISOString(),
      })
      .eq('id', connectedAccountId)
      .throwOnError();
    const fetchSpy = mockIntuit((url) =>
      url.includes('/cdc') ? Response.json({ CDCResponse: [{ QueryResponse: [] }] }) : undefined,
    );

    const result = await syncQuickbooksRealms([realm, 'not-connected']);

    expect(result.synced).toContain(connectedAccountId);
    expect(
      fetchSpy.mock.calls.filter(([u]) => String(u).includes(`/company/${realm}/cdc`)),
    ).not.toHaveLength(0);
    const intuitUrls = fetchSpy.mock.calls
      .map(([u]) => String(u))
      .filter((u) => u.includes('intuit.com'));
    expect(intuitUrls.some((u) => u.includes('not-connected'))).toBe(false);
  });
});
