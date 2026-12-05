import { createServiceClient } from '@/src/db/service';
import { getFinanceSummary, toSkyFinance } from '@/src/server/finance/summary';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');

describe('getFinanceSummary', () => {
  let fx: AgentFixture;

  beforeAll(async () => {
    fx = await createAgentFixture('finance');
    // The owner's books are company-visible; Bob's second company is private.
    const books = await fx.connect(fx.owner, 'quickbooks', 'accounting', 'company');
    const privateBooks = await fx.connect(fx.bob, 'quickbooks', 'accounting', 'private');
    const service = createServiceClient();
    const record = (account: string, entity: string, id: string, fields: object) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: account,
      entity,
      provider_id: id,
      raw: {},
      ...fields,
    });
    await service
      .from('accounting_records')
      .insert([
        record(books, 'Account', 'a1', {
          name: 'Checking',
          account_type: 'Bank',
          balance: 1000,
          currency: 'USD',
        }),
        record(books, 'Account', 'a2', {
          name: 'Savings',
          account_type: 'Bank',
          balance: 500.5,
          currency: 'USD',
        }),
        record(books, 'Account', 'a3', { name: 'Sales', account_type: 'Income', balance: 9999 }),
        record(books, 'Account', 'a4', {
          name: 'Closed',
          account_type: 'Bank',
          balance: 7777,
          deleted_at: NOW.toISOString(),
        }),
        record(privateBooks, 'Account', 'b1', {
          name: 'Hidden',
          account_type: 'Bank',
          balance: 100000,
        }),
        record(books, 'Invoice', 'i1', {
          name: 'Acme',
          number: '1001',
          balance: 250,
          due_date: '2026-11-20',
        }),
        record(books, 'Invoice', 'i2', {
          name: 'Paid Co',
          number: '1002',
          balance: 0,
          due_date: '2026-11-01',
        }),
        record(books, 'Invoice', 'i3', {
          name: 'Not due',
          number: '1003',
          balance: 80,
          due_date: '2026-12-20',
        }),
        record(books, 'Bill', 'bl1', { name: 'Landlord', balance: 1200, due_date: '2026-12-09' }),
        record(books, 'Bill', 'bl2', { name: 'Later', balance: 50, due_date: '2026-12-30' }),
      ])
      .throwOnError();
    await service
      .from('accounting_cash_daily')
      .insert([
        {
          workspace_id: fx.workspaceId,
          connected_account_id: books,
          day: '2026-11-05',
          cash: 1200,
        },
        {
          workspace_id: fx.workspaceId,
          connected_account_id: books,
          day: '2026-12-01',
          cash: 1400,
        },
        {
          workspace_id: fx.workspaceId,
          connected_account_id: books,
          day: '2026-12-05',
          cash: 1500.5,
        },
        { workspace_id: fx.workspaceId, connected_account_id: books, day: '2026-09-01', cash: 1 },
      ])
      .throwOnError();
    await service
      .from('accounting_report_snapshots')
      .insert({
        workspace_id: fx.workspaceId,
        connected_account_id: books,
        report_name: 'ProfitAndLoss',
        period_start: '2026-12-01',
        period_end: '2026-12-05',
        payload: {
          Rows: {
            Row: [
              {
                group: 'Income',
                Summary: { ColData: [{ value: 'Total Income' }, { value: '4200.00' }] },
              },
              {
                group: 'Expenses',
                Summary: { ColData: [{ value: 'Total Expenses' }, { value: '900.00' }] },
              },
            ],
          },
        },
      })
      .throwOnError();
  });
  afterAll(() => fx.cleanup());

  it('sums what the owner can see: cash, revenue, overdue invoices and bills due this week', async () => {
    const supabase = await fx.signIn(fx.owner);
    const summary = (await getFinanceSummary(supabase, [fx.workspaceId], NOW)).get(fx.workspaceId)!;

    expect(summary.cash).toBe(1500.5);
    expect(summary.currency).toBe('USD');
    expect(summary.cashDaily).toEqual([1200, 1400, 1500.5]);
    expect(summary.cashMonthAgo).toBe(1200);
    expect(summary.revenueMonthToDate).toBe(4200);
    expect(summary.needsYou).toEqual([
      { kind: 'overdue_invoice', name: 'Acme', number: '1001', amount: 250, dueDate: '2026-11-20' },
      { kind: 'bill_due', name: 'Landlord', number: null, amount: 1200, dueDate: '2026-12-09' },
    ]);
  });

  it('counts only books each user may see', async () => {
    // Company visibility reaches the owner and explicit shares, not every member.
    const alice = await fx.signIn(fx.alice);
    expect((await getFinanceSummary(alice, [fx.workspaceId], NOW)).has(fx.workspaceId)).toBe(false);

    // Bob sees his private books only, not the owner's.
    const bob = await fx.signIn(fx.bob);
    expect((await getFinanceSummary(bob, [fx.workspaceId], NOW)).get(fx.workspaceId)!.cash).toBe(
      100000,
    );

    const outsider = crypto.randomUUID();
    expect((await getFinanceSummary(alice, [outsider], NOW)).has(outsider)).toBe(false);
  });
});

describe('toSkyFinance', () => {
  it('formats the cash and revenue tiles and the needs-you rows', () => {
    const { tiles, needsYou } = toSkyFinance({
      currency: 'USD',
      cash: 412800,
      cashDaily: [1, 2, 3],
      cashMonthAgo: 400000,
      revenueMonthToDate: 186400,
      needsYou: [
        {
          kind: 'overdue_invoice',
          name: 'Acme',
          number: '1001',
          amount: 250,
          dueDate: '2026-11-20',
        },
      ],
    });
    expect(tiles[0]).toMatchObject({
      id: 'cash-on-hand',
      value: '$412,800',
      deltaLabel: '+3% vs a month ago',
      sparklineData: [1, 2, 3],
    });
    expect(tiles[1]).toMatchObject({
      id: 'revenue-this-month',
      value: '$186,400',
      variant: 'stat-icon',
    });
    expect(needsYou).toEqual([
      {
        category: 'Overdue invoice',
        description: 'Acme · #1001 · due Nov 20',
        amountLabel: '$250',
      },
    ]);
  });
});
