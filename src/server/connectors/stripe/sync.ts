import { createServiceClient } from '@/src/db/service';
import { stripeGet, stripeList } from '@/src/server/connectors/stripe/client';

// Stripe objects land in accounting_records (0035) under these entity
// names, kept apart from QuickBooks' so the two never add up together.
const ENTITY: Record<string, string> = {
  customer: 'StripeCustomer',
  charge: 'StripeCharge',
  invoice: 'StripeInvoice',
  subscription: 'StripeSubscription',
  payout: 'StripePayout',
};

// Customers in full; everything else for the last 24 months.
const LISTS: { path: string; params?: Record<string, string>; since: boolean }[] = [
  { path: '/v1/customers', since: false },
  { path: '/v1/charges', since: true },
  { path: '/v1/invoices', since: true },
  { path: '/v1/subscriptions', params: { status: 'all' }, since: true },
  { path: '/v1/payouts', since: true },
];
const TRANSACTION_MONTHS = 24;
// Stripe keeps events for 30 days; past that, only a full import catches up.
const EVENT_RETENTION_MS = 29 * 24 * 60 * 60 * 1000;
const EVENT_OVERLAP_S = 5 * 60;

// https://docs.stripe.com/currencies#zero-decimal
// shortcut: ISK/HUF/TWD/UGX special cases are treated as two-decimal; add them if a merchant bills in one.
const ZERO_DECIMAL = new Set(
  'bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf'.split(' '),
);

export type StripeObject = Record<string, unknown> & {
  id: string;
  object?: string;
  currency?: string | null;
  created?: number;
};

const toMajor = (minor: unknown, currency: string | null | undefined) =>
  typeof minor === 'number' ? (ZERO_DECIMAL.has(currency ?? '') ? minor : minor / 100) : null;
const toDate = (seconds: unknown) =>
  typeof seconds === 'number' ? new Date(seconds * 1000).toISOString().slice(0, 10) : null;
const customerId = (customer: unknown) =>
  typeof customer === 'string'
    ? customer
    : ((customer as { id?: string } | null | undefined)?.id ?? null);

type Item = {
  quantity?: number | null;
  price?: {
    unit_amount?: number | null;
    recurring?: { interval?: string; interval_count?: number } | null;
  } | null;
};
const PER_MONTH: Record<string, number> = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };

// Monthly recurring revenue of one subscription, in minor units.
// shortcut: list prices only, before discounts and taxes; read discounts if MRR looks high.
function monthlyMinor(subscription: StripeObject): number {
  const items = (subscription.items as { data?: Item[] } | undefined)?.data ?? [];
  return items.reduce((sum, item) => {
    const recurring = item.price?.recurring;
    const perMonth = PER_MONTH[recurring?.interval ?? ''];
    if (!perMonth || item.price?.unit_amount == null) return sum;
    return (
      sum +
      (item.price.unit_amount * (item.quantity ?? 1) * perMonth) / (recurring?.interval_count || 1)
    );
  }, 0);
}

export function toRecord(workspaceId: string, connectedAccountId: string, row: StripeObject) {
  const entity = ENTITY[row.object ?? ''];
  const currency = row.currency ?? null;
  const base = {
    workspace_id: workspaceId,
    connected_account_id: connectedAccountId,
    entity,
    provider_id: row.id,
    name: null as string | null,
    number: null as string | null,
    account_type: null,
    counterparty_id: customerId(row.customer),
    txn_date: toDate(row.created),
    due_date: null as string | null,
    total: null as number | null,
    balance: null as number | null,
    currency,
    raw: row,
    deleted_at: null,
    updated_at: new Date().toISOString(),
  };
  switch (row.object) {
    case 'customer':
      return { ...base, name: (row.name ?? row.email ?? null) as string | null };
    case 'charge':
      // Net of refunds, so revenue sums don't count refunded money.
      return {
        ...base,
        name: ((row.billing_details as { name?: string } | undefined)?.name ?? null) as
          string | null,
        total: toMajor(Number(row.amount) - Number(row.amount_refunded ?? 0), currency),
      };
    case 'invoice':
      return {
        ...base,
        name: (row.customer_name ?? row.customer_email ?? null) as string | null,
        number: (row.number ?? null) as string | null,
        total: toMajor(row.total, currency),
        balance: toMajor(row.amount_remaining, currency),
        due_date: toDate(row.due_date),
      };
    case 'subscription':
      return { ...base, total: toMajor(Math.round(monthlyMinor(row)), currency) };
    case 'payout':
      return { ...base, total: toMajor(row.amount, currency), due_date: toDate(row.arrival_date) };
  }
  return base;
}

async function upsert(workspaceId: string, connectedAccountId: string, rows: StripeObject[]) {
  const records = rows
    .filter((row) => ENTITY[row.object ?? ''])
    .map((row) => toRecord(workspaceId, connectedAccountId, row));
  if (!records.length) return;
  await createServiceClient()
    .from('accounting_records')
    .upsert(records, { onConflict: 'connected_account_id,entity,provider_id' })
    .throwOnError();
}

// The balance as Stripe returns it, one snapshot per day.
async function refreshBalance(connectedAccountId: string, workspaceId: string, now: Date) {
  const today = now.toISOString().slice(0, 10);
  const payload = await stripeGet<Record<string, unknown>>(connectedAccountId, '/v1/balance');
  await createServiceClient()
    .from('accounting_report_snapshots')
    .upsert(
      {
        workspace_id: workspaceId,
        connected_account_id: connectedAccountId,
        report_name: 'StripeBalance',
        period_start: today,
        period_end: today,
        payload,
        fetched_at: now.toISOString(),
      },
      { onConflict: 'connected_account_id,report_name,period_start,period_end' },
    )
    .throwOnError();
}

async function readAccount(connectedAccountId: string) {
  const { data } = await createServiceClient()
    .from('connected_accounts')
    .select('workspace_id, last_synced_at')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  return data as { workspace_id: string; last_synced_at: string | null };
}

async function markSynced(connectedAccountId: string, now: Date, backfill: boolean) {
  await createServiceClient()
    .from('connected_accounts')
    .update({
      last_synced_at: now.toISOString(),
      ...(backfill ? { backfill_completed_at: now.toISOString() } : {}),
    })
    .eq('id', connectedAccountId)
    .throwOnError();
}

// The full import: idempotent, so resume-backfills can simply run it again
// when a first import is cut off by the function time limit.
export async function syncStripeAccount(
  connectedAccountId: string,
  now: Date = new Date(),
): Promise<void> {
  const { workspace_id: workspaceId } = await readAccount(connectedAccountId);
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - TRANSACTION_MONTHS);
  const sinceSeconds = String(Math.floor(since.getTime() / 1000));

  for (const list of LISTS) {
    const params = { ...list.params, ...(list.since ? { 'created[gte]': sinceSeconds } : {}) };
    for await (const page of stripeList<StripeObject>(connectedAccountId, list.path, params)) {
      await upsert(workspaceId, connectedAccountId, page);
    }
  }
  await refreshBalance(connectedAccountId, workspaceId, now);
  await markSynced(connectedAccountId, now, true);
}

// The daily catch-up: every change since the last sync, from Stripe's
// event log, applied oldest first so the newest state wins.
export async function syncStripeChanges(
  connectedAccountId: string,
  now: Date = new Date(),
): Promise<void> {
  const account = await readAccount(connectedAccountId);
  const lastSynced = account.last_synced_at ? Date.parse(account.last_synced_at) : null;
  if (lastSynced === null || now.getTime() - lastSynced > EVENT_RETENTION_MS) {
    return syncStripeAccount(connectedAccountId, now);
  }

  const events: { type: string; data: { object: StripeObject } }[] = [];
  const params = { 'created[gte]': String(Math.floor(lastSynced / 1000) - EVENT_OVERLAP_S) };
  for await (const page of stripeList<{ id: string; type: string; data: { object: StripeObject } }>(
    connectedAccountId,
    '/v1/events',
    params,
  )) {
    events.push(...page);
  }

  const supabase = createServiceClient();
  for (const event of events.reverse()) {
    const object = event.data.object;
    const entity = ENTITY[object.object ?? ''];
    if (!entity) continue;
    // A canceled subscription is kept (status canceled); a deleted customer
    // or draft invoice is gone from Stripe, so it's hidden here too.
    if (event.type.endsWith('.deleted') && object.object !== 'subscription') {
      await supabase
        .from('accounting_records')
        .update({ deleted_at: now.toISOString() })
        .eq('connected_account_id', connectedAccountId)
        .eq('entity', entity)
        .eq('provider_id', object.id)
        .throwOnError();
      continue;
    }
    await upsert(account.workspace_id, connectedAccountId, [object]);
  }
  await refreshBalance(connectedAccountId, account.workspace_id, now);
  await markSynced(connectedAccountId, now, false);
}
