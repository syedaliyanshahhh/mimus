import { createServiceClient } from '@/src/db/service';
import { getStripeSummary, toSkyStripe } from '@/src/server/finance/stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const NOW = new Date('2026-12-14T12:00:00Z');

describe('getStripeSummary', () => {
  let fx: AgentFixture;

  beforeAll(async () => {
    fx = await createAgentFixture('stripe-finance');
    // The owner's Stripe is company-visible; Bob's is private.
    const stripe = await fx.connect(fx.owner, 'stripe', 'payments', 'company');
    const hidden = await fx.connect(fx.bob, 'stripe', 'payments', 'private');
    const service = createServiceClient();
    const record = (account: string, entity: string, id: string, fields: object) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: account,
      entity,
      provider_id: id,
      currency: 'usd',
      raw: {},
      ...fields,
    });
    const charge = (account: string, id: string, total: number, date: string, status: string) =>
      record(account, 'StripeCharge', id, {
        total,
        txn_date: date,
        counterparty_id: 'cus_1',
        raw: { status },
      });
    await service
      .from('accounting_records')
      .insert([
        record(stripe, 'StripeCustomer', 'cus_1', { name: 'Ada Corp', txn_date: '2026-01-01' }),
        record(stripe, 'StripeSubscription', 'sub_1', { total: 70, raw: { status: 'active' } }),
        record(stripe, 'StripeSubscription', 'sub_2', { total: 30, raw: { status: 'past_due' } }),
        record(stripe, 'StripeSubscription', 'sub_3', { total: 99, raw: { status: 'trialing' } }),
        record(stripe, 'StripeSubscription', 'sub_4', { total: 50, raw: { status: 'canceled' } }),
        charge(stripe, 'ch_1', 120, '2026-12-02', 'succeeded'),
        charge(stripe, 'ch_2', 80, '2026-12-10', 'succeeded'),
        charge(stripe, 'ch_3', 500, '2026-11-20', 'succeeded'),
        charge(stripe, 'ch_4', 40, '2026-12-12', 'failed'),
        charge(stripe, 'ch_5', 10, '2026-10-01', 'failed'),
        record(stripe, 'StripeInvoice', 'in_1', {
          name: 'Ada Corp',
          number: 'ADA-1',
          balance: 50,
          due_date: '2026-12-01',
        }),
        record(stripe, 'StripePayout', 'po_1', {
          total: 300,
          due_date: '2026-12-16',
          raw: { status: 'in_transit' },
        }),
        record(stripe, 'StripePayout', 'po_0', {
          total: 900,
          due_date: '2026-12-01',
          raw: { status: 'paid' },
        }),
        charge(hidden, 'ch_h', 100000, '2026-12-03', 'succeeded'),
      ])
      .throwOnError();
    await service
      .from('accounting_report_snapshots')
      .insert({
        workspace_id: fx.workspaceId,
        connected_account_id: stripe,
        report_name: 'StripeBalance',
        period_start: '2026-12-14',
        period_end: '2026-12-14',
        payload: {
          available: [
            { amount: 25000, currency: 'usd' },
            { amount: 900, currency: 'eur' },
          ],
          pending: [{ amount: 7500, currency: 'usd' }],
        },
      })
      .throwOnError();
  });
  afterAll(() => fx.cleanup());

  it('adds up what the owner can see: MRR, revenue, failures, balance, payouts', async () => {
    const supabase = await fx.signIn(fx.owner);
    const summary = (await getStripeSummary(supabase, [fx.workspaceId], NOW)).get(fx.workspaceId)!;

    expect(summary).toMatchObject({
      currency: 'usd',
      mrr: 100,
      activeSubscriptions: 2,
      revenueMonthToDate: 200,
      failedPayments30d: 1,
      balanceAvailable: 250,
      balancePending: 75,
      nextPayout: { amount: 300, arrivalDate: '2026-12-16' },
    });
    expect(summary.recentPayments.map((p) => p.id)).toEqual([
      'ch_4',
      'ch_2',
      'ch_1',
      'ch_3',
      'ch_5',
    ]);
    expect(summary.recentPayments[0]).toMatchObject({
      customer: 'Ada Corp',
      amount: 40,
      status: 'failed',
      date: '2026-12-12',
    });
    expect(summary.customers.map((c) => c.name)).toEqual(['Ada Corp']);
    expect(summary.needsYou).toEqual([
      { kind: 'failed_payment', name: 'Ada Corp', number: null, amount: 40, date: '2026-12-12' },
      {
        kind: 'past_due_invoice',
        name: 'Ada Corp',
        number: 'ADA-1',
        amount: 50,
        date: '2026-12-01',
      },
    ]);
  });

  it('counts only payments each user may see', async () => {
    // Bob's private account never reaches the owner's totals (checked above);
    // Alice, a member with no share, sees no Stripe data at all.
    const alice = await fx.signIn(fx.alice);
    expect(
      (await getStripeSummary(alice, [fx.workspaceId], NOW)).get(fx.workspaceId),
    ).toBeUndefined();
    const bob = await fx.signIn(fx.bob);
    const bobs = (await getStripeSummary(bob, [fx.workspaceId], NOW)).get(fx.workspaceId)!;
    expect(bobs.revenueMonthToDate).toBe(100000);
  });

  it('shapes Sky tiles and needs-you rows', async () => {
    const supabase = await fx.signIn(fx.owner);
    const summary = (await getStripeSummary(supabase, [fx.workspaceId], NOW)).get(fx.workspaceId)!;
    const { tiles, needsYou } = toSkyStripe(summary);
    expect(tiles.map((t) => [t.label, t.value])).toEqual([
      ['MRR', '$100'],
      ['Stripe revenue this month', '$200'],
      ['Stripe balance', '$325'],
      ['Failed payments, 30 days', '1'],
    ]);
    expect(needsYou[0]).toMatchObject({ category: 'Failed payment', amountLabel: '$40' });
  });
});
