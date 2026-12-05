import { createServiceClient } from '@/src/db/service';
import { getInvoiceDetail } from '@/src/server/finance/invoice';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');

describe('getInvoiceDetail', () => {
  let fx: AgentFixture;
  let openId: string;

  beforeAll(async () => {
    fx = await createAgentFixture('invoice');
    const books = await fx.connect(fx.owner, 'quickbooks', 'accounting', 'private');
    const record = (entity: string, id: string, fields: object) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: books,
      entity,
      provider_id: id,
      currency: 'USD',
      raw: {},
      ...fields,
    });
    const paidBy = (invoiceIds: string[]) => ({
      Line: invoiceIds.map((TxnId) => ({ LinkedTxn: [{ TxnId, TxnType: 'Invoice' }] })),
    });
    const { data } = await createServiceClient()
      .from('accounting_records')
      .insert([
        record('Customer', 'c1', {
          name: 'Acme',
          raw: { PrimaryEmailAddr: { Address: 'ap@acme.test' } },
        }),
        // The open one: 1500, partly paid, 10 days overdue.
        record('Invoice', 'i1', {
          name: 'Acme',
          number: '1037',
          counterparty_id: 'c1',
          total: 1500,
          balance: 1000,
          txn_date: '2026-10-26',
          due_date: '2026-11-25',
        }),
        // Past invoices, paid after 20 and 40 days.
        record('Invoice', 'i0', {
          name: 'Acme',
          number: '1001',
          counterparty_id: 'c1',
          total: 200,
          balance: 0,
          txn_date: '2026-08-01',
          due_date: '2026-08-31',
        }),
        record('Invoice', 'i9', {
          name: 'Acme',
          number: '1002',
          counterparty_id: 'c1',
          total: 300,
          balance: 0,
          txn_date: '2026-09-01',
          due_date: '2026-10-01',
        }),
        record('Payment', 'p1', {
          counterparty_id: 'c1',
          total: 200,
          txn_date: '2026-08-21',
          raw: paidBy(['i0']),
        }),
        record('Payment', 'p2', {
          counterparty_id: 'c1',
          total: 300,
          txn_date: '2026-10-11',
          raw: paidBy(['i9']),
        }),
        record('Payment', 'p3', {
          counterparty_id: 'c1',
          total: 500,
          txn_date: '2026-11-30',
          raw: paidBy(['i1']),
        }),
      ])
      .select('id, provider_id')
      .throwOnError();
    openId = data!.find((row) => row.provider_id === 'i1')!.id;
  });
  afterAll(() => fx.cleanup());

  it('maps an invoice to a Ground detail with payments, contact and payment history', async () => {
    const supabase = await fx.signIn(fx.owner);
    const detail = (await getInvoiceDetail(supabase, openId, NOW))!;

    expect(detail).toMatchObject({
      dealId: openId,
      department: 'finance',
      title: 'Invoice #1037 · Acme',
      amountLabel: '$1,500',
      balanceLabel: '$1,000 due',
      stageLabel: 'Overdue 10 days',
      people: [{ name: 'Acme', role: 'ap@acme.test' }],
      insightLines: ['Acme pays in 30 days on average, across 2 paid invoices.'],
    });
    expect(detail.timeline.map((entry) => [entry.date, entry.title])).toEqual([
      ['Nov 30', 'Payment received'],
      ['Nov 25', 'Due'],
      ['Oct 26', 'Invoice created'],
    ]);
    expect(detail.timeline[0].detail).toBe('$500');
  });

  it('is null for an id the user cannot see, or that is not an id at all', async () => {
    const alice = await fx.signIn(fx.alice);
    expect(await getInvoiceDetail(alice, openId, NOW)).toBeNull();
    const owner = await fx.signIn(fx.owner);
    expect(await getInvoiceDetail(owner, 'not-a-uuid', NOW)).toBeNull();
  });
});
