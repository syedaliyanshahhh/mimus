import { syncStripeAccount, syncStripeChanges } from '@/src/server/connectors/stripe/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { list, makeFixtureFactory, mockStripe, stubStripeEnv } from './fixtures';

const NOW = new Date('2026-12-14T12:00:00Z');
const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);

// Shapes from Stripe's API reference; only the fields Mimus reads.
const OBJECTS: Record<string, Record<string, unknown>[]> = {
  '/v1/customers': [{ id: 'cus_1', object: 'customer', name: 'Ada Corp', email: 'a@ada.test' }],
  '/v1/charges': [
    {
      id: 'ch_1',
      object: 'charge',
      amount: 12345,
      amount_refunded: 345,
      currency: 'usd',
      status: 'succeeded',
      paid: true,
      customer: 'cus_1',
      created: ts('2026-12-02T00:00:00Z'),
    },
    {
      id: 'ch_2',
      object: 'charge',
      amount: 5000,
      amount_refunded: 0,
      currency: 'jpy',
      status: 'succeeded',
      paid: true,
      customer: null,
      created: ts('2026-12-03T00:00:00Z'),
    },
  ],
  '/v1/invoices': [
    {
      id: 'in_1',
      object: 'invoice',
      number: 'ADA-0001',
      customer: 'cus_1',
      customer_name: 'Ada Corp',
      total: 5000,
      amount_remaining: 5000,
      currency: 'usd',
      status: 'open',
      created: ts('2026-11-01T00:00:00Z'),
      due_date: ts('2026-11-30T00:00:00Z'),
    },
  ],
  '/v1/subscriptions': [
    {
      id: 'sub_1',
      object: 'subscription',
      customer: 'cus_1',
      status: 'active',
      currency: 'usd',
      created: ts('2026-01-01T00:00:00Z'),
      items: {
        data: [
          {
            quantity: 3,
            price: { unit_amount: 2000, recurring: { interval: 'month', interval_count: 1 } },
          },
          {
            quantity: 1,
            price: { unit_amount: 12000, recurring: { interval: 'year', interval_count: 1 } },
          },
        ],
      },
    },
  ],
  '/v1/payouts': [
    {
      id: 'po_1',
      object: 'payout',
      amount: 10000,
      currency: 'usd',
      status: 'in_transit',
      created: ts('2026-12-13T00:00:00Z'),
      arrival_date: ts('2026-12-16T00:00:00Z'),
    },
  ],
};

describe('syncStripeAccount', () => {
  const fx = makeFixtureFactory();
  const listParams = new Map<string, URLSearchParams>();

  beforeEach(() => {
    stubStripeEnv();
    listParams.clear();
    mockStripe((url) => {
      if (url.pathname === '/v1/balance') {
        return Response.json({
          object: 'balance',
          available: [{ amount: 25000, currency: 'usd' }],
          pending: [{ amount: 7500, currency: 'usd' }],
        });
      }
      const rows = OBJECTS[url.pathname];
      if (!rows) return undefined;
      listParams.set(url.pathname, url.searchParams);
      return list(rows);
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function records(connectedAccountId: string) {
    const { data } = await fx.supabase
      .from('accounting_records')
      .select(
        'entity, provider_id, name, number, counterparty_id, txn_date, due_date, total, balance, currency, deleted_at',
      )
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    return new Map((data ?? []).map((row) => [row.provider_id as string, row]));
  }

  it('imports customers, payments, invoices, subscriptions, payouts and the balance', async () => {
    const { connectedAccountId } = await fx.makeAccount();

    await syncStripeAccount(connectedAccountId, NOW);

    const rows = await records(connectedAccountId);
    expect(rows.get('cus_1')).toMatchObject({ entity: 'StripeCustomer', name: 'Ada Corp' });
    // Net of refunds, in major units.
    expect(rows.get('ch_1')).toMatchObject({
      entity: 'StripeCharge',
      total: 120,
      currency: 'usd',
      counterparty_id: 'cus_1',
      txn_date: '2026-12-02',
    });
    // Yen has no minor unit.
    expect(rows.get('ch_2')).toMatchObject({ total: 5000, currency: 'jpy' });
    expect(rows.get('in_1')).toMatchObject({
      entity: 'StripeInvoice',
      number: 'ADA-0001',
      name: 'Ada Corp',
      total: 50,
      balance: 50,
      due_date: '2026-11-30',
    });
    // 3 x $20/month + $120/year = $70 a month.
    expect(rows.get('sub_1')).toMatchObject({ entity: 'StripeSubscription', total: 70 });
    expect(rows.get('po_1')).toMatchObject({
      entity: 'StripePayout',
      total: 100,
      due_date: '2026-12-16',
    });

    // Transactions are read for the last 24 months only.
    expect(listParams.get('/v1/charges')!.get('created[gte]')).toBe(
      String(ts('2024-12-14T12:00:00Z')),
    );
    expect(listParams.get('/v1/subscriptions')!.get('status')).toBe('all');

    const { data: snapshot } = await fx.supabase
      .from('accounting_report_snapshots')
      .select('payload')
      .eq('connected_account_id', connectedAccountId)
      .eq('report_name', 'StripeBalance')
      .single()
      .throwOnError();
    expect(snapshot!.payload).toMatchObject({ available: [{ amount: 25000, currency: 'usd' }] });

    const { data: account } = await fx.supabase
      .from('connected_accounts')
      .select('backfill_completed_at, last_synced_at')
      .eq('id', connectedAccountId)
      .single()
      .throwOnError();
    expect(account!.backfill_completed_at).not.toBeNull();
    expect(account!.last_synced_at).not.toBeNull();
  });

  it('is idempotent: a second run updates rows in place', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    await syncStripeAccount(connectedAccountId, NOW);
    await syncStripeAccount(connectedAccountId, NOW);
    expect((await records(connectedAccountId)).size).toBe(6);
  });
});

describe('syncStripeChanges', () => {
  const fx = makeFixtureFactory();
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('applies events since the last sync, oldest first, and marks deleted objects', async () => {
    stubStripeEnv();
    const lastSynced = '2026-12-13T12:00:00Z';
    const { workspaceId, connectedAccountId } = await fx.makeAccount({ lastSyncedAt: lastSynced });
    await fx.supabase
      .from('accounting_records')
      .insert({
        workspace_id: workspaceId,
        connected_account_id: connectedAccountId,
        entity: 'StripeCustomer',
        provider_id: 'cus_gone',
      })
      .throwOnError();
    const invoice = OBJECTS['/v1/invoices'][0];
    let eventParams: URLSearchParams | null = null;
    mockStripe((url) => {
      if (url.pathname === '/v1/balance') {
        return Response.json({ object: 'balance', available: [], pending: [] });
      }
      if (url.pathname !== '/v1/events') return undefined;
      eventParams = url.searchParams;
      // Newest first, as Stripe lists them.
      return list([
        { type: 'invoice.paid', data: { object: { ...invoice, amount_remaining: 0 } } },
        { type: 'customer.deleted', data: { object: { id: 'cus_gone', object: 'customer' } } },
        { type: 'invoice.finalized', data: { object: invoice } },
        { type: 'account.updated', data: { object: { id: 'acct_x', object: 'account' } } },
      ]);
    });

    await syncStripeChanges(connectedAccountId, NOW);

    // Five minutes of overlap, so an event created mid-sync isn't missed.
    expect(eventParams!.get('created[gte]')).toBe(String(ts(lastSynced) - 300));
    const { data } = await fx.supabase
      .from('accounting_records')
      .select('provider_id, balance, deleted_at')
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    const rows = new Map((data ?? []).map((row) => [row.provider_id, row]));
    expect(Number(rows.get('in_1')!.balance)).toBe(0);
    expect(rows.get('cus_gone')!.deleted_at).not.toBeNull();
    expect(rows.has('acct_x')).toBe(false);
  });

  it('falls back to a full import when the last sync is older than Stripe keeps events', async () => {
    stubStripeEnv();
    const { connectedAccountId } = await fx.makeAccount({ lastSyncedAt: '2026-10-01T00:00:00Z' });
    const paths: string[] = [];
    mockStripe((url) => {
      paths.push(url.pathname);
      return url.pathname === '/v1/balance'
        ? Response.json({ available: [], pending: [] })
        : list([]);
    });

    await syncStripeChanges(connectedAccountId, NOW);

    expect(paths).not.toContain('/v1/events');
    expect(paths).toContain('/v1/customers');
  });
});
