import type { GroundDetail, TimelineEntry } from '@/src/mock/types';
import type { SupabaseClient } from '@supabase/supabase-js';

// Ground for one QuickBooks invoice. Pass the user's own client: an
// invoice they can't see under RLS reads as missing.

export type InvoiceDetail = GroundDetail & { balanceLabel: string };

type LinkedPayment = {
  txn_date: string | null;
  total: number | null;
  raw: { Line?: { LinkedTxn?: { TxnId?: string; TxnType?: string }[] }[] };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const shortDate = (date: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(date),
  );
const paidInvoiceIds = (payment: LinkedPayment) =>
  (payment.raw.Line ?? []).flatMap((line) =>
    (line.LinkedTxn ?? []).filter((t) => t.TxnType === 'Invoice').map((t) => t.TxnId),
  );

export async function getInvoiceDetail(
  supabase: SupabaseClient,
  id: string,
  now: Date = new Date(),
): Promise<InvoiceDetail | null> {
  if (!UUID.test(id)) return null;
  const { data: invoice, error } = await supabase
    .from('accounting_records')
    .select(
      'id, connected_account_id, provider_id, name, number, counterparty_id, total, balance, currency, txn_date, due_date',
    )
    .eq('id', id)
    .eq('entity', 'Invoice')
    .maybeSingle();
  if (error) throw error;
  if (!invoice) return null;

  // Everything else about this customer, from the same QuickBooks company.
  const sameCustomer = (entity: string, columns: string) =>
    supabase
      .from('accounting_records')
      .select(columns)
      .eq('connected_account_id', invoice.connected_account_id)
      .eq('entity', entity)
      .eq(entity === 'Customer' ? 'provider_id' : 'counterparty_id', invoice.counterparty_id ?? '');
  const [customer, invoices, payments] = await Promise.all([
    sameCustomer('Customer', 'name, raw').maybeSingle<{
      name: string | null;
      raw: { PrimaryEmailAddr?: { Address?: string } };
    }>(),
    sameCustomer('Invoice', 'provider_id, txn_date').returns<
      { provider_id: string; txn_date: string | null }[]
    >(),
    sameCustomer('Payment', 'txn_date, total, raw').returns<LinkedPayment[]>(),
  ]);
  for (const result of [customer, invoices, payments]) if (result.error) throw result.error;

  const money = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: invoice.currency ?? 'USD',
    maximumFractionDigits: 0,
  });
  const customerName = invoice.name ?? customer.data?.name ?? 'Unnamed customer';
  const balance = Number(invoice.balance ?? 0);
  const today = now.toISOString().slice(0, 10);
  const overdueDays = invoice.due_date ? days(invoice.due_date, today) : 0;
  const status = balance <= 0 ? 'Paid' : overdueDays > 0 ? `Overdue ${overdueDays} days` : 'Open';

  const timeline: (TimelineEntry & { at: string })[] = [];
  if (invoice.txn_date) {
    timeline.push({
      at: invoice.txn_date,
      date: '',
      title: 'Invoice created',
      detail: money.format(Number(invoice.total ?? 0)),
    });
  }
  if (invoice.due_date) {
    timeline.push({ at: invoice.due_date, date: '', title: 'Due', detail: status });
  }
  for (const payment of payments.data ?? []) {
    if (payment.txn_date && paidInvoiceIds(payment).includes(invoice.provider_id)) {
      timeline.push({
        at: payment.txn_date,
        date: '',
        title: 'Payment received',
        detail: money.format(Number(payment.total ?? 0)),
      });
    }
  }
  timeline.sort((a, b) => b.at.localeCompare(a.at));

  // Average days from invoice to payment over this customer's other invoices.
  const issued = new Map((invoices.data ?? []).map((row) => [row.provider_id, row.txn_date]));
  const waits = (payments.data ?? []).flatMap((payment) =>
    paidInvoiceIds(payment)
      .filter((txnId) => txnId !== invoice.provider_id)
      .map((txnId) => issued.get(txnId!))
      .filter((date): date is string => !!date && !!payment.txn_date)
      .map((date) => days(date, payment.txn_date!)),
  );
  const average = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null;

  return {
    dealId: invoice.id,
    department: 'finance',
    title: `Invoice${invoice.number ? ` #${invoice.number}` : ''} · ${customerName}`,
    amountLabel: money.format(Number(invoice.total ?? 0)),
    balanceLabel: balance > 0 ? `${money.format(balance)} due` : 'Paid in full',
    stageLabel: status,
    owner: customerName,
    timeline: timeline.map(({ at, ...entry }) => ({ ...entry, date: shortDate(at) })),
    people: customer.data
      ? [
          {
            name: customer.data.name ?? customerName,
            role: customer.data.raw.PrimaryEmailAddr?.Address ?? 'Customer',
          },
        ]
      : [],
    files: [],
    insightLines: [
      average === null
        ? `No paid invoices from ${customerName} yet to learn from.`
        : `${customerName} pays in ${average} days on average, across ${waits.length} paid invoice${waits.length === 1 ? '' : 's'}.`,
    ],
  };
}
