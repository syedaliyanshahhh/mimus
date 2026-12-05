import { syncQuickbooksAccount } from '@/src/server/connectors/quickbooks/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockIntuit, stubQuickbooksEnv } from './fixtures';

// Sandbox-shaped rows (field names from QBO's v3 entities).
const ROWS: Record<string, Record<string, unknown>[]> = {
  Account: [
    { Id: '35', Name: 'Checking', AccountType: 'Bank', CurrentBalance: 1201 },
    { Id: '36', Name: 'Savings', AccountType: 'Bank', CurrentBalance: 800 },
    {
      Id: '84',
      Name: 'Accounts Receivable (A/R)',
      AccountType: 'Accounts Receivable',
      CurrentBalance: 5281.52,
    },
  ],
  Customer: [{ Id: '1', DisplayName: "Amy's Bird Sanctuary", Balance: 239 }],
  Invoice: [
    {
      Id: '130',
      DocNumber: '1037',
      TxnDate: '2026-10-01',
      DueDate: '2026-10-31',
      TotalAmt: 362.07,
      Balance: 362.07,
      CustomerRef: { value: '1', name: "Amy's Bird Sanctuary" },
      CurrencyRef: { value: 'USD' },
    },
  ],
};

describe('syncQuickbooksAccount', () => {
  const fx = makeFixtureFactory();
  const queries: string[] = [];
  const reports: string[] = [];

  beforeEach(() => {
    stubQuickbooksEnv();
    queries.length = 0;
    reports.length = 0;
    mockIntuit((url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/query')) {
        const query = parsed.searchParams.get('query')!;
        queries.push(query);
        const entity = query.match(/FROM (\w+)/)![1];
        const start = Number(query.match(/STARTPOSITION (\d+)/)![1]);
        const page = (ROWS[entity] ?? []).slice(start - 1, start - 1 + 1000);
        return Response.json({ QueryResponse: { [entity]: page } });
      }
      const report = parsed.pathname.match(/\/reports\/(\w+)$/);
      if (report) {
        reports.push(`${report[1]}?${parsed.searchParams}`);
        return Response.json({ Header: { ReportName: report[1] }, Rows: { Row: [] } });
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('imports entities, snapshots reports, records today’s cash, and marks the import done', async () => {
    const { connectedAccountId } = await fx.makeAccount();

    await syncQuickbooksAccount(connectedAccountId, new Date('2026-12-05T12:00:00Z'));

    const { data: invoice } = await fx.supabase
      .from('accounting_records')
      .select('name, number, counterparty_id, txn_date, due_date, total, balance, currency')
      .eq('connected_account_id', connectedAccountId)
      .eq('entity', 'Invoice')
      .single()
      .throwOnError();
    expect(invoice).toEqual({
      name: "Amy's Bird Sanctuary",
      number: '1037',
      counterparty_id: '1',
      txn_date: '2026-10-01',
      due_date: '2026-10-31',
      total: 362.07,
      balance: 362.07,
      currency: 'USD',
    });
    const { data: customer } = await fx.supabase
      .from('accounting_records')
      .select('name')
      .eq('connected_account_id', connectedAccountId)
      .eq('entity', 'Customer')
      .single()
      .throwOnError();
    expect(customer!.name).toBe("Amy's Bird Sanctuary");

    // Cash = the Bank accounts only, not A/R.
    const { data: cash } = await fx.supabase
      .from('accounting_cash_daily')
      .select('day, cash')
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    expect(cash).toEqual([{ day: '2026-12-05', cash: 2001 }]);

    const { data: snapshots } = await fx.supabase
      .from('accounting_report_snapshots')
      .select('report_name, period_start, period_end')
      .eq('connected_account_id', connectedAccountId)
      .throwOnError();
    expect(snapshots).toContainEqual({
      report_name: 'ProfitAndLoss',
      period_start: '2026-12-01',
      period_end: '2026-12-05',
    });
    expect(
      reports.some(
        (r) => r.startsWith('ProfitAndLoss?') && r.includes('summarize_column_by=Month'),
      ),
    ).toBe(true);

    const { data: account } = await fx.supabase
      .from('connected_accounts')
      .select('backfill_completed_at, last_synced_at')
      .eq('id', connectedAccountId)
      .single()
      .throwOnError();
    expect(account!.backfill_completed_at).not.toBeNull();
    expect(account!.last_synced_at).not.toBeNull();
  });

  it('only loads the last 24 months of transactions', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    await syncQuickbooksAccount(connectedAccountId, new Date('2026-12-05T12:00:00Z'));

    expect(queries.find((q) => q.includes('FROM Invoice'))).toContain(
      "WHERE TxnDate >= '2024-12-05'",
    );
    expect(queries.find((q) => q.includes('FROM Customer'))).not.toContain('WHERE');
  });

  it('pages through more than 1000 results', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    const many = Array.from({ length: 1000 }, (_, i) => ({ Id: String(i), DisplayName: `C${i}` }));
    ROWS.Customer = many;
    try {
      await syncQuickbooksAccount(connectedAccountId, new Date('2026-12-05T12:00:00Z'));
    } finally {
      ROWS.Customer = [{ Id: '1', DisplayName: "Amy's Bird Sanctuary", Balance: 239 }];
    }
    const customerQueries = queries.filter((q) => q.includes('FROM Customer'));
    expect(customerQueries).toEqual([
      'SELECT * FROM Customer STARTPOSITION 1 MAXRESULTS 1000',
      'SELECT * FROM Customer STARTPOSITION 1001 MAXRESULTS 1000',
    ]);
  });

  it('can run again without duplicating anything', async () => {
    const { connectedAccountId } = await fx.makeAccount();
    const now = new Date('2026-12-05T12:00:00Z');
    await syncQuickbooksAccount(connectedAccountId, now);
    await syncQuickbooksAccount(connectedAccountId, now);

    const { count } = await fx.supabase
      .from('accounting_records')
      .select('id', { count: 'exact', head: true })
      .eq('connected_account_id', connectedAccountId);
    expect(count).toBe(5);
  });
});
