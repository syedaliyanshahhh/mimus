import { createServiceClient } from '@/src/db/service';
import { agingBucket, getReceivables, largestOverdue } from '@/src/server/finance/receivables';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');

describe('getReceivables', () => {
  let fx: AgentFixture;

  beforeAll(async () => {
    fx = await createAgentFixture('receivables');
    const books = await fx.connect(fx.owner, 'quickbooks', 'accounting', 'private');
    const record = (entity: string, id: string, fields: object) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: books,
      entity,
      provider_id: id,
      raw: {},
      currency: 'USD',
      ...fields,
    });
    await createServiceClient()
      .from('accounting_records')
      .insert([
        // 40 days overdue, invoiced inside the 90-day window.
        record('Invoice', 'i1', {
          name: 'Acme',
          number: '1',
          total: 600,
          balance: 600,
          txn_date: '2026-09-26',
          due_date: '2026-10-26',
        }),
        // Not yet due.
        record('Invoice', 'i2', {
          name: 'Birch',
          number: '2',
          total: 300,
          balance: 300,
          txn_date: '2026-11-20',
          due_date: '2026-12-20',
        }),
        // Paid: counts toward invoicing, not toward what is owed.
        record('Invoice', 'i3', {
          name: 'Cedar',
          number: '3',
          total: 300,
          balance: 0,
          txn_date: '2026-11-01',
          due_date: '2026-12-01',
        }),
        // Old and overdue, invoiced before the window.
        record('Invoice', 'i4', {
          name: 'Acme',
          number: '4',
          total: 100,
          balance: 100,
          txn_date: '2026-05-01',
          due_date: '2026-06-01',
        }),
        record('Bill', 'b1', { name: 'Landlord', balance: 1200, due_date: '2026-12-09' }),
        record('Bill', 'b2', { name: 'Overdue vendor', balance: 50, due_date: '2026-12-01' }),
        record('Bill', 'b3', { name: 'Later', balance: 999, due_date: '2026-12-30' }),
      ])
      .throwOnError();
  });
  afterAll(() => fx.cleanup());

  it('lists open invoices oldest-due first with AR, overdue AR, DSO and AP due this week', async () => {
    const supabase = await fx.signIn(fx.owner);
    const receivables = (await getReceivables(supabase, fx.workspaceId, NOW))!;

    expect(receivables.invoices.map((i) => [i.number, i.customer, i.daysOverdue])).toEqual([
      ['4', 'Acme', 187],
      ['1', 'Acme', 40],
      ['2', 'Birch', 0],
    ]);
    expect(receivables.arOutstanding).toBe(1000);
    expect(receivables.overdueAr).toBe(700);
    // 1000 owed / 1200 invoiced in 90 days * 90 days.
    expect(receivables.dso).toBe(75);
    expect(receivables.apDueIn7Days).toBe(1250);
    expect(receivables.currency).toBe('USD');
  });

  it('is null for someone who cannot see any QuickBooks books', async () => {
    const supabase = await fx.signIn(fx.alice);
    expect(await getReceivables(supabase, fx.workspaceId, NOW)).toBeNull();
  });
});

describe('aging', () => {
  it('buckets by days overdue', () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual([
      'current',
      '1-30',
      '1-30',
      '31-60',
      '31-60',
      '61-90',
      '61-90',
      '90+',
    ]);
  });

  it('names the customer owing the most overdue money and their share', () => {
    const invoice = (customer: string, balance: number, daysOverdue: number) => ({
      id: customer + balance,
      customer,
      number: null,
      balance,
      dueDate: null,
      daysOverdue,
    });
    expect(
      largestOverdue([
        invoice('Acme', 100, 5),
        invoice('Birch', 250, 10),
        invoice('Acme', 200, 40),
        invoice('Cedar', 999, 0),
      ]),
    ).toEqual({ customer: 'Acme', amount: 300, share: 300 / 550, invoiceId: 'Acme100' });
    expect(largestOverdue([invoice('Cedar', 999, 0)])).toBeNull();
  });
});
