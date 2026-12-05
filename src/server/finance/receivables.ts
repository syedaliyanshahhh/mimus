import type { SupabaseClient } from '@supabase/supabase-js';

// Canopy Finance: what customers owe and what is due out, for one
// workspace. Pass the user's own client: RLS decides whose books count.

export interface OpenInvoice {
  id: string;
  customer: string | null;
  number: string | null;
  balance: number;
  dueDate: string | null;
  // 0 when not yet due or with no due date.
  daysOverdue: number;
}

export interface Receivables {
  currency: string | null;
  invoices: OpenInvoice[];
  arOutstanding: number;
  overdueAr: number;
  // Days sales outstanding over the last 90 days; null with no invoicing.
  dso: number | null;
  apDueIn7Days: number;
}

export const AGING_BUCKETS = [
  { id: 'current', label: 'Current' },
  { id: '1-30', label: '1–30 days' },
  { id: '31-60', label: '31–60 days' },
  { id: '61-90', label: '61–90 days' },
  { id: '90+', label: '90+ days' },
] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number]['id'];

const DAY_MS = 24 * 60 * 60 * 1000;
const DSO_DAYS = 90;
const AP_DAYS = 7;
const isoDate = (date: Date) => date.toISOString().slice(0, 10);

export function agingBucket(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return '1-30';
  if (daysOverdue <= 60) return '31-60';
  if (daysOverdue <= 90) return '61-90';
  return '90+';
}

// The customer owing the most overdue money, their share of it, and their
// oldest overdue invoice (invoices arrive oldest-due first).
export function largestOverdue(
  invoices: OpenInvoice[],
): { customer: string; amount: number; share: number; invoiceId: string } | null {
  const byCustomer = new Map<string, { amount: number; invoiceId: string }>();
  let total = 0;
  for (const invoice of invoices) {
    if (invoice.daysOverdue <= 0) continue;
    const customer = invoice.customer ?? 'Unnamed customer';
    const entry = byCustomer.get(customer) ?? { amount: 0, invoiceId: invoice.id };
    entry.amount += invoice.balance;
    byCustomer.set(customer, entry);
    total += invoice.balance;
  }
  let top: { customer: string; amount: number; invoiceId: string } | null = null;
  for (const [customer, entry] of byCustomer) {
    if (!top || entry.amount > top.amount) top = { customer, ...entry };
  }
  return top && { ...top, share: top.amount / total };
}

export async function getReceivables(
  supabase: SupabaseClient,
  workspaceId: string,
  now: Date = new Date(),
): Promise<Receivables | null> {
  const today = isoDate(now);
  const todayMs = Date.parse(today);

  const [books, open, invoiced, bills] = await Promise.all([
    supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('provider', 'quickbooks'),
    // shortcut: at most 1000 open invoices (PostgREST's row cap); page if a company has more.
    supabase
      .from('accounting_records')
      .select('id, name, number, balance, due_date, currency')
      .eq('workspace_id', workspaceId)
      .eq('entity', 'Invoice')
      .gt('balance', 0)
      .order('due_date', { ascending: true, nullsFirst: false }),
    supabase
      .from('accounting_records')
      .select('total')
      .eq('workspace_id', workspaceId)
      .eq('entity', 'Invoice')
      .gte('txn_date', isoDate(new Date(todayMs - DSO_DAYS * DAY_MS))),
    supabase
      .from('accounting_records')
      .select('balance')
      .eq('workspace_id', workspaceId)
      .eq('entity', 'Bill')
      .gt('balance', 0)
      .lte('due_date', isoDate(new Date(todayMs + AP_DAYS * DAY_MS))),
  ]);
  for (const { error } of [books, open, invoiced, bills]) if (error) throw error;
  if (!books.count) return null;

  const invoices: OpenInvoice[] = (open.data ?? []).map((row) => ({
    id: row.id,
    customer: row.name,
    number: row.number,
    balance: Number(row.balance),
    dueDate: row.due_date,
    daysOverdue: row.due_date
      ? Math.max(0, Math.round((todayMs - Date.parse(row.due_date)) / DAY_MS))
      : 0,
  }));
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const arOutstanding = sum(invoices.map((i) => i.balance));
  const invoicedTotal = sum((invoiced.data ?? []).map((row) => Number(row.total ?? 0)));

  return {
    currency: open.data?.[0]?.currency ?? null,
    invoices,
    arOutstanding,
    overdueAr: sum(invoices.filter((i) => i.daysOverdue > 0).map((i) => i.balance)),
    dso: invoicedTotal > 0 ? Math.round((arOutstanding / invoicedTotal) * DSO_DAYS) : null,
    apDueIn7Days: sum((bills.data ?? []).map((row) => Number(row.balance))),
  };
}
