import type { KpiTile, NeedsYouItem } from '@/src/mock/types';
import type { SupabaseClient } from '@supabase/supabase-js';

// Stripe figures per workspace from the synced Stripe rows (0038), for Sky,
// Canopy and the AI. Pass the user's own client: RLS on accounting_records
// decides whose Stripe accounts are counted.

export interface StripePayment {
  id: string;
  customer: string | null;
  amount: number;
  status: string | null;
  date: string | null;
}

export interface StripeNeedsYou {
  kind: 'failed_payment' | 'past_due_invoice';
  name: string | null;
  number: string | null;
  amount: number;
  date: string;
}

export interface StripeSummary {
  // shortcut: every figure is in the account's most-used currency only; add a per-currency breakdown when a multi-currency merchant asks.
  currency: string;
  mrr: number;
  activeSubscriptions: number;
  revenueMonthToDate: number;
  failedPayments30d: number;
  balanceAvailable: number;
  balancePending: number;
  nextPayout: { amount: number; arrivalDate: string } | null;
  recentPayments: StripePayment[];
  customers: { id: string; name: string | null; since: string | null }[];
  upcomingPayouts: { id: string; amount: number; arrivalDate: string | null }[];
  needsYou: StripeNeedsYou[];
}

const LIST_LIMIT = 20;
const NEEDS_YOU_LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
// Mirrors the zero-decimal set in connectors/stripe/sync.ts for the balance,
// which is stored as Stripe returns it (minor units).
const ZERO_DECIMAL = new Set(
  'bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf'.split(' '),
);
const toMajor = (minor: number, currency: string) =>
  ZERO_DECIMAL.has(currency) ? minor : minor / 100;

type Totals = {
  workspace_id: string;
  currency: string | null;
  mrr: number | string;
  active_subscriptions: number;
  revenue_month_to_date: number | string;
  failed_payments: number;
  charges: number;
};
type Funds = { amount: number; currency: string }[];
type Balance = { available?: Funds; pending?: Funds };

export async function getStripeSummary(
  supabase: SupabaseClient,
  workspaceIds: string[],
  now: Date = new Date(),
): Promise<Map<string, StripeSummary>> {
  const today = isoDate(now);
  const monthStart = `${today.slice(0, 8)}01`;
  const failedSince = isoDate(new Date(now.getTime() - 30 * DAY_MS));
  const recentFailuresSince = isoDate(new Date(now.getTime() - 7 * DAY_MS));
  const perWorkspace = LIST_LIMIT * workspaceIds.length;

  const [totals, payments, customers, payouts, invoices, balances] = await Promise.all([
    supabase.rpc('stripe_totals', {
      p_workspace_ids: workspaceIds,
      p_month_start: monthStart,
      p_failed_since: failedSince,
    }),
    supabase
      .from('accounting_records')
      .select(
        'workspace_id, provider_id, counterparty_id, name, total, currency, txn_date, status:raw->>status',
      )
      .in('workspace_id', workspaceIds)
      .eq('entity', 'StripeCharge')
      .order('txn_date', { ascending: false })
      .limit(perWorkspace),
    supabase
      .from('accounting_records')
      .select('workspace_id, provider_id, name, txn_date')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'StripeCustomer')
      .order('txn_date', { ascending: false })
      .limit(perWorkspace),
    supabase
      .from('accounting_records')
      .select('workspace_id, provider_id, total, currency, due_date')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'StripePayout')
      .in('raw->>status', ['pending', 'in_transit'])
      .order('due_date')
      .limit(perWorkspace),
    supabase
      .from('accounting_records')
      .select('workspace_id, name, number, balance, currency, due_date')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'StripeInvoice')
      .gt('balance', 0)
      .lt('due_date', today)
      .order('due_date')
      .limit(NEEDS_YOU_LIMIT * workspaceIds.length),
    supabase
      .from('accounting_report_snapshots')
      .select('workspace_id, connected_account_id, payload')
      .in('workspace_id', workspaceIds)
      .eq('report_name', 'StripeBalance')
      .order('period_end', { ascending: false }),
  ]);
  for (const { error } of [totals, payments, customers, payouts, invoices, balances]) {
    if (error) throw error;
  }

  // The dominant currency per workspace: most charges, then most MRR.
  const result = new Map<string, StripeSummary>();
  const ranked = [...((totals.data ?? []) as Totals[])].sort(
    (a, b) => b.charges - a.charges || Number(b.mrr) - Number(a.mrr),
  );
  for (const row of ranked) {
    if (result.has(row.workspace_id) || !row.currency) continue;
    result.set(row.workspace_id, {
      currency: row.currency,
      mrr: Number(row.mrr),
      activeSubscriptions: row.active_subscriptions,
      revenueMonthToDate: Number(row.revenue_month_to_date),
      failedPayments30d: row.failed_payments,
      balanceAvailable: 0,
      balancePending: 0,
      nextPayout: null,
      recentPayments: [],
      customers: [],
      upcomingPayouts: [],
      needsYou: [],
    });
  }

  // Newest balance snapshot per Stripe account, summed per workspace.
  const seen = new Set<string>();
  for (const row of balances.data ?? []) {
    const summary = result.get(row.workspace_id);
    if (!summary || seen.has(row.connected_account_id)) continue;
    seen.add(row.connected_account_id);
    const payload = row.payload as Balance;
    const sum = (funds: Funds | undefined) =>
      (funds ?? [])
        .filter((f) => f.currency === summary.currency)
        .reduce((total, f) => total + toMajor(f.amount, summary.currency), 0);
    summary.balanceAvailable += sum(payload.available);
    summary.balancePending += sum(payload.pending);
  }

  const customerNames = new Map<string, string | null>();
  for (const row of customers.data ?? []) {
    customerNames.set(row.provider_id, row.name);
    const summary = result.get(row.workspace_id);
    if (summary && summary.customers.length < LIST_LIMIT) {
      summary.customers.push({ id: row.provider_id, name: row.name, since: row.txn_date });
    }
  }

  for (const row of payments.data ?? []) {
    const summary = result.get(row.workspace_id);
    if (!summary || row.currency !== summary.currency) continue;
    const payment = {
      id: row.provider_id,
      customer: (row.counterparty_id && customerNames.get(row.counterparty_id)) || row.name,
      amount: Number(row.total ?? 0),
      status: row.status,
      date: row.txn_date,
    };
    if (summary.recentPayments.length < LIST_LIMIT) summary.recentPayments.push(payment);
    if (
      payment.status === 'failed' &&
      payment.date &&
      payment.date >= recentFailuresSince &&
      summary.needsYou.length < NEEDS_YOU_LIMIT
    ) {
      summary.needsYou.push({
        kind: 'failed_payment',
        name: payment.customer,
        number: null,
        amount: payment.amount,
        date: payment.date,
      });
    }
  }

  for (const row of invoices.data ?? []) {
    const summary = result.get(row.workspace_id);
    if (!summary || row.currency !== summary.currency) continue;
    if (summary.needsYou.length >= NEEDS_YOU_LIMIT) continue;
    summary.needsYou.push({
      kind: 'past_due_invoice',
      name: row.name,
      number: row.number,
      amount: Number(row.balance),
      date: row.due_date,
    });
  }

  for (const row of payouts.data ?? []) {
    const summary = result.get(row.workspace_id);
    if (!summary || row.currency !== summary.currency) continue;
    const payout = {
      id: row.provider_id,
      amount: Number(row.total ?? 0),
      arrivalDate: row.due_date,
    };
    summary.upcomingPayouts.push(payout);
    if (!summary.nextPayout && payout.arrivalDate) {
      summary.nextPayout = { amount: payout.amount, arrivalDate: payout.arrivalDate };
    }
  }

  return result;
}

export function stripeMoney(currency: string) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    maximumFractionDigits: 0,
  });
}

export const shortDate = (date: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(date),
  );

// Shapes a summary into the existing Sky tile and Needs-you row types.
export function toSkyStripe(summary: StripeSummary): {
  tiles: KpiTile[];
  needsYou: NeedsYouItem[];
} {
  const money = stripeMoney(summary.currency);
  return {
    tiles: [
      {
        id: 'stripe-mrr',
        label: 'MRR',
        value: money.format(summary.mrr),
        variant: 'stat-icon',
        statIconLabel: `${summary.activeSubscriptions} active subscriptions, from Stripe`,
      },
      {
        id: 'stripe-revenue',
        label: 'Stripe revenue this month',
        value: money.format(summary.revenueMonthToDate),
        variant: 'stat-icon',
        statIconLabel: 'Month to date, net of refunds',
      },
      {
        id: 'stripe-balance',
        label: 'Stripe balance',
        value: money.format(summary.balanceAvailable + summary.balancePending),
        variant: 'stat-icon',
        statIconLabel: summary.nextPayout
          ? `${money.format(summary.nextPayout.amount)} payout arriving ${shortDate(summary.nextPayout.arrivalDate)}`
          : `${money.format(summary.balancePending)} pending`,
      },
      {
        id: 'stripe-failed',
        label: 'Failed payments, 30 days',
        value: String(summary.failedPayments30d),
        variant: 'stat-icon',
        statIconLabel: 'From Stripe',
      },
    ],
    needsYou: summary.needsYou.map((item) => ({
      category: item.kind === 'failed_payment' ? 'Failed payment' : 'Past-due invoice',
      description: [
        item.name ?? 'Unnamed customer',
        item.number && `#${item.number}`,
        item.kind === 'failed_payment' ? shortDate(item.date) : `due ${shortDate(item.date)}`,
      ]
        .filter(Boolean)
        .join(' · '),
      amountLabel: money.format(item.amount),
    })),
  };
}
