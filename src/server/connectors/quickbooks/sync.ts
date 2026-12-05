import { createServiceClient } from '@/src/db/service';
import { qboGet } from '@/src/server/connectors/quickbooks/client';

// Everything quickbookplan.md's later steps read. Transactions are loaded
// for the last 24 months only; lists (accounts, customers, ...) in full.
export const LISTS = ['Account', 'Customer', 'Vendor', 'Class', 'Department'];
export const TRANSACTIONS = [
  'Invoice',
  'Payment',
  'Bill',
  'BillPayment',
  'Estimate',
  'SalesReceipt',
  'CreditMemo',
  'Deposit',
  'Purchase',
];
const TRANSACTION_MONTHS = 24;
const PAGE_SIZE = 1000; // QBO's query maximum

export type QboRow = Record<string, unknown> & {
  Id: string;
  CustomerRef?: { value?: string; name?: string };
  VendorRef?: { value?: string; name?: string };
  CurrencyRef?: { value?: string };
};

// shortcut: dates are UTC, not the company's time zone; a sync just after
// midnight UTC files under the next day. Read CompanyInfo's time zone if
// owners in far-off zones notice.
const isoDate = (date: Date) => date.toISOString().slice(0, 10);

function monthsBefore(date: Date, months: number): Date {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

export function toRecord(
  workspaceId: string,
  connectedAccountId: string,
  entity: string,
  row: QboRow,
) {
  return {
    workspace_id: workspaceId,
    connected_account_id: connectedAccountId,
    entity,
    provider_id: row.Id,
    // A transaction has no name of its own; it shows its customer's or vendor's.
    name: (row.DisplayName ?? row.Name ?? row.CustomerRef?.name ?? row.VendorRef?.name ?? null) as
      string | null,
    number: (row.DocNumber ?? null) as string | null,
    account_type: (row.AccountType ?? null) as string | null,
    counterparty_id: row.CustomerRef?.value ?? row.VendorRef?.value ?? null,
    txn_date: (row.TxnDate ?? null) as string | null,
    due_date: (row.DueDate ?? null) as string | null,
    total: (row.TotalAmt ?? null) as number | null,
    // An Account's balance is CurrentBalance; a transaction's or customer's is Balance.
    balance: (row.Balance ?? row.CurrentBalance ?? null) as number | null,
    currency: row.CurrencyRef?.value ?? null,
    raw: row,
    deleted_at: null,
    updated_at: new Date().toISOString(),
  };
}

async function importEntity(
  connectedAccountId: string,
  workspaceId: string,
  entity: string,
  since: string | null,
): Promise<void> {
  const where = since ? ` WHERE TxnDate >= '${since}'` : '';
  for (let start = 1; ; start += PAGE_SIZE) {
    const { QueryResponse } = await qboGet<{ QueryResponse: Record<string, QboRow[]> }>(
      connectedAccountId,
      '/query',
      { query: `SELECT * FROM ${entity}${where} STARTPOSITION ${start} MAXRESULTS ${PAGE_SIZE}` },
    );
    const rows = QueryResponse[entity] ?? [];
    if (rows.length) {
      await createServiceClient()
        .from('accounting_records')
        .upsert(
          rows.map((row) => toRecord(workspaceId, connectedAccountId, entity, row)),
          { onConflict: 'connected_account_id,entity,provider_id' },
        )
        .throwOnError();
    }
    if (rows.length < PAGE_SIZE) return;
  }
}

// One snapshot per report and period; a re-run the same day replaces it.
export async function refreshReports(
  connectedAccountId: string,
  workspaceId: string,
  now: Date,
): Promise<void> {
  const today = isoDate(now);
  const monthStart = `${today.slice(0, 8)}01`;
  const yearAgo = `${isoDate(monthsBefore(now, 11)).slice(0, 8)}01`;
  const reports: { name: string; start: string; params: Record<string, string> }[] = [
    {
      name: 'ProfitAndLoss',
      start: monthStart,
      params: { start_date: monthStart, end_date: today },
    },
    {
      name: 'ProfitAndLoss',
      start: yearAgo,
      params: { start_date: yearAgo, end_date: today, summarize_column_by: 'Month' },
    },
    { name: 'BalanceSheet', start: today, params: { start_date: today, end_date: today } },
    { name: 'AgedReceivables', start: today, params: { report_date: today } },
    { name: 'AgedPayables', start: today, params: { report_date: today } },
    { name: 'CashFlow', start: monthStart, params: { start_date: monthStart, end_date: today } },
  ];

  const supabase = createServiceClient();
  for (const report of reports) {
    const payload = await qboGet<Record<string, unknown>>(
      connectedAccountId,
      `/reports/${report.name}`,
      report.params,
    );
    await supabase
      .from('accounting_report_snapshots')
      .upsert(
        {
          workspace_id: workspaceId,
          connected_account_id: connectedAccountId,
          report_name: report.name,
          period_start: report.start,
          period_end: today,
          payload,
          fetched_at: now.toISOString(),
        },
        { onConflict: 'connected_account_id,report_name,period_start,period_end' },
      )
      .throwOnError();
  }
}

// Today's cash: the sum of Bank account balances just imported. QBO keeps
// no history of this, so the daily sync builds the Sky sparkline's series.
export async function recordCash(connectedAccountId: string, workspaceId: string, now: Date) {
  const supabase = createServiceClient();
  const { data: banks } = await supabase
    .from('accounting_records')
    .select('balance')
    .eq('connected_account_id', connectedAccountId)
    .eq('entity', 'Account')
    .eq('account_type', 'Bank')
    .is('deleted_at', null)
    .throwOnError();
  const cash = (banks ?? []).reduce((sum, row) => sum + Number(row.balance ?? 0), 0);
  await supabase
    .from('accounting_cash_daily')
    .upsert({
      workspace_id: workspaceId,
      connected_account_id: connectedAccountId,
      day: isoDate(now),
      cash,
    })
    .throwOnError();
}

// The full import: idempotent, so resume-backfills can simply run it again
// when a first import is cut off by the function time limit.
export async function syncQuickbooksAccount(
  connectedAccountId: string,
  now: Date = new Date(),
): Promise<void> {
  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .select('workspace_id')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  const workspaceId = account!.workspace_id as string;
  const since = isoDate(monthsBefore(now, TRANSACTION_MONTHS));

  for (const entity of LISTS) await importEntity(connectedAccountId, workspaceId, entity, null);
  for (const entity of TRANSACTIONS)
    await importEntity(connectedAccountId, workspaceId, entity, since);
  await refreshReports(connectedAccountId, workspaceId, now);
  await recordCash(connectedAccountId, workspaceId, now);

  await supabase
    .from('connected_accounts')
    .update({ backfill_completed_at: now.toISOString(), last_synced_at: now.toISOString() })
    .eq('id', connectedAccountId)
    .throwOnError();
}
