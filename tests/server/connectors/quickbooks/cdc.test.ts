import { syncQuickbooksChanges } from '@/src/server/connectors/quickbooks/cdc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockIntuit, stubQuickbooksEnv } from './fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');

describe('syncQuickbooksChanges', () => {
  const fx = makeFixtureFactory();
  const calls: string[] = [];

  beforeEach(() => {
    stubQuickbooksEnv();
    calls.length = 0;
    mockIntuit((url) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname.split('/').slice(4).join('/'));
      if (parsed.pathname.endsWith('/cdc')) {
        return Response.json({
          CDCResponse: [
            {
              QueryResponse: [
                {
                  Invoice: [
                    {
                      Id: '130',
                      DocNumber: '1037',
                      TotalAmt: 400,
                      Balance: 0,
                      TxnDate: '2026-12-01',
                    },
                    { Id: '131', status: 'Deleted', domain: 'QBO' },
                  ],
                },
                {
                  Account: [
                    { Id: '35', Name: 'Checking', AccountType: 'Bank', CurrentBalance: 1500 },
                  ],
                },
              ],
            },
          ],
        });
      }
      if (parsed.pathname.endsWith('/query')) {
        return Response.json({ QueryResponse: {} });
      }
      if (parsed.pathname.includes('/reports/')) return Response.json({ Rows: {} });
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function syncedAccount(lastSyncedAt: string | null) {
    const account = await fx.makeAccount();
    await fx.supabase
      .from('connected_accounts')
      .update({ last_synced_at: lastSyncedAt, backfill_completed_at: lastSyncedAt })
      .eq('id', account.connectedAccountId)
      .throwOnError();
    await fx.supabase
      .from('accounting_records')
      .insert(
        ['130', '131'].map((id) => ({
          workspace_id: account.workspaceId,
          connected_account_id: account.connectedAccountId,
          entity: 'Invoice',
          provider_id: id,
          balance: 400,
        })),
      )
      .throwOnError();
    return account;
  }

  async function invoices(connectedAccountId: string) {
    const { data } = await fx.supabase
      .from('accounting_records')
      .select('provider_id, balance, deleted_at')
      .eq('connected_account_id', connectedAccountId)
      .eq('entity', 'Invoice')
      .order('provider_id')
      .throwOnError();
    return data!;
  }

  it('applies changes since the last sync: updates, deletions and today’s cash', async () => {
    const { connectedAccountId } = await syncedAccount('2026-12-04T12:00:00Z');

    await syncQuickbooksChanges(connectedAccountId, NOW, { reports: false });

    const [paid, deleted] = await invoices(connectedAccountId);
    expect(paid).toMatchObject({ provider_id: '130', balance: 0, deleted_at: null });
    expect(deleted.deleted_at).not.toBeNull();
    expect(calls).toEqual(['cdc']); // one metered call, no reports
    const { data: cash } = await fx.supabase
      .from('accounting_cash_daily')
      .select('cash')
      .eq('connected_account_id', connectedAccountId)
      .single()
      .throwOnError();
    expect(cash!.cash).toBe(1500);
    const { data: account } = await fx.supabase
      .from('connected_accounts')
      .select('last_synced_at')
      .eq('id', connectedAccountId)
      .single()
      .throwOnError();
    expect(new Date(account!.last_synced_at).toISOString()).toBe(NOW.toISOString());
  });

  it('asks for changes since the last sync, and refreshes reports when told to', async () => {
    const { connectedAccountId } = await syncedAccount('2026-12-04T12:00:00Z');
    const fetchSpy = vi.mocked(globalThis.fetch);

    await syncQuickbooksChanges(connectedAccountId, NOW, { reports: true });

    const cdcUrl = new URL(
      String(fetchSpy.mock.calls.find(([u]) => String(u).includes('/cdc'))![0]),
    );
    expect(cdcUrl.searchParams.get('changedSince')).toBe('2026-12-04T12:00:00.000Z');
    expect(cdcUrl.searchParams.get('entities')).toContain('Invoice');
    expect(calls.filter((c) => c.startsWith('reports/')).length).toBeGreaterThan(0);
  });

  it('falls back to a full import when the last sync is beyond CDC’s 30-day window', async () => {
    const { connectedAccountId } = await syncedAccount('2026-10-01T00:00:00Z');

    await syncQuickbooksChanges(connectedAccountId, NOW, { reports: false });

    expect(calls).not.toContain('cdc');
    expect(calls).toContain('query');
  });
});
