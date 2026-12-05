import type { KpiTile, NeedsYouItem } from '@/src/mock/types';
import type { SupabaseClient } from '@supabase/supabase-js';

// Money figures per workspace from the QuickBooks tables (0035), for Sky
// tiles and Universe cards. Pass the user's own client: RLS on the
// accounting tables decides whose books are counted.

export interface FinanceNeedsYou {
  kind: 'overdue_invoice' | 'bill_due';
  name: string | null;
  number: string | null;
  amount: number;
  dueDate: string;
}

export interface FinanceSummary {
  currency: string | null;
  cash: number;
  // Daily cash since the same date last month, oldest first.
  cashDaily: number[];
  cashMonthAgo: number | null;
  revenueMonthToDate: number | null;
  needsYou: FinanceNeedsYou[];
}

const BILL_LOOKAHEAD_DAYS = 7;
const NEEDS_YOU_LIMIT = 10;

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

// QBO's P&L keeps Total Income in the summary row of the "Income" group.
function totalIncome(payload: unknown): number | null {
  const rows = (
    payload as {
      Rows?: { Row?: { group?: string; Summary?: { ColData?: { value?: string }[] } }[] };
    }
  )?.Rows?.Row;
  const value = rows?.find((row) => row.group === 'Income')?.Summary?.ColData?.[1]?.value;
  return value === undefined ? null : Number(value);
}

export async function getFinanceSummary(
  supabase: SupabaseClient,
  workspaceIds: string[],
  now: Date = new Date(),
): Promise<Map<string, FinanceSummary>> {
  const today = isoDate(now);
  const monthAgoDate = new Date(now);
  monthAgoDate.setUTCMonth(monthAgoDate.getUTCMonth() - 1);
  const monthAgo = isoDate(monthAgoDate);
  const monthStart = `${today.slice(0, 8)}01`;
  const billsUntil = isoDate(new Date(now.getTime() + BILL_LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000));

  const [banks, cashDays, reports, overdue, bills] = await Promise.all([
    supabase
      .from('accounting_records')
      .select('workspace_id, balance, currency')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'Account')
      .eq('account_type', 'Bank'),
    supabase
      .from('accounting_cash_daily')
      .select('workspace_id, day, cash')
      .in('workspace_id', workspaceIds)
      .gte('day', monthAgo)
      .order('day'),
    supabase
      .from('accounting_report_snapshots')
      .select('workspace_id, connected_account_id, period_end, payload')
      .in('workspace_id', workspaceIds)
      .eq('report_name', 'ProfitAndLoss')
      .eq('period_start', monthStart)
      .order('period_end', { ascending: false }),
    supabase
      .from('accounting_records')
      .select('workspace_id, name, number, balance, due_date')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'Invoice')
      .gt('balance', 0)
      .lt('due_date', today)
      .order('due_date')
      .limit(NEEDS_YOU_LIMIT * workspaceIds.length),
    supabase
      .from('accounting_records')
      .select('workspace_id, name, number, balance, due_date')
      .in('workspace_id', workspaceIds)
      .eq('entity', 'Bill')
      .gt('balance', 0)
      .gte('due_date', today)
      .lte('due_date', billsUntil)
      .order('due_date')
      .limit(NEEDS_YOU_LIMIT * workspaceIds.length),
  ]);
  for (const { error } of [banks, cashDays, reports, overdue, bills]) if (error) throw error;

  const result = new Map<string, FinanceSummary>();
  // A workspace appears only once the user can see some of its books.
  const summaryFor = (workspaceId: string) => {
    let summary = result.get(workspaceId);
    if (!summary) {
      summary = {
        currency: null,
        cash: 0,
        cashDaily: [],
        cashMonthAgo: null,
        revenueMonthToDate: null,
        needsYou: [],
      };
      result.set(workspaceId, summary);
    }
    return summary;
  };

  for (const row of banks.data ?? []) {
    const summary = summaryFor(row.workspace_id);
    summary.cash += Number(row.balance ?? 0);
    summary.currency ??= row.currency;
  }

  // Several QuickBooks companies in one workspace add up per day.
  const byDay = new Map<string, Map<string, number>>();
  for (const row of cashDays.data ?? []) {
    const days = byDay.get(row.workspace_id) ?? new Map<string, number>();
    days.set(row.day, (days.get(row.day) ?? 0) + Number(row.cash));
    byDay.set(row.workspace_id, days);
  }
  for (const [workspaceId, days] of byDay) {
    const summary = summaryFor(workspaceId);
    summary.cashDaily = [...days.values()];
    summary.cashMonthAgo = days.get(monthAgo) ?? null;
  }

  // Newest snapshot per QuickBooks company, summed per workspace.
  const seen = new Set<string>();
  for (const row of reports.data ?? []) {
    if (seen.has(row.connected_account_id)) continue;
    seen.add(row.connected_account_id);
    const income = totalIncome(row.payload);
    if (income === null) continue;
    const summary = summaryFor(row.workspace_id);
    summary.revenueMonthToDate = (summary.revenueMonthToDate ?? 0) + income;
  }

  const addNeedsYou = (rows: typeof overdue.data, kind: FinanceNeedsYou['kind']) => {
    for (const row of rows ?? []) {
      const summary = summaryFor(row.workspace_id);
      if (summary.needsYou.length >= NEEDS_YOU_LIMIT) continue;
      summary.needsYou.push({
        kind,
        name: row.name,
        number: row.number,
        amount: Number(row.balance),
        dueDate: row.due_date,
      });
    }
  };
  addNeedsYou(overdue.data, 'overdue_invoice');
  addNeedsYou(bills.data, 'bill_due');

  return result;
}

// Shapes a summary into the existing Sky tile and Needs-you row types.
export function toSkyFinance(summary: FinanceSummary): {
  tiles: KpiTile[];
  needsYou: NeedsYouItem[];
} {
  const money = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: summary.currency ?? 'USD',
    maximumFractionDigits: 0,
  });
  const change = summary.cashMonthAgo
    ? Math.round(((summary.cash - summary.cashMonthAgo) / Math.abs(summary.cashMonthAgo)) * 100)
    : null;
  const dueLabel = (date: string) =>
    new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
      new Date(date),
    );

  return {
    tiles: [
      {
        id: 'cash-on-hand',
        label: 'Cash on hand',
        value: money.format(summary.cash),
        variant: 'sparkline',
        deltaLabel:
          change === null ? undefined : `${change >= 0 ? '+' : ''}${change}% vs a month ago`,
        sparklineData: summary.cashDaily,
      },
      {
        id: 'revenue-this-month',
        label: 'Revenue this month',
        value: summary.revenueMonthToDate === null ? '—' : money.format(summary.revenueMonthToDate),
        // shortcut: no revenue target setting yet, so no progress bar; add workspace_settings.monthly_revenue_target when owners ask.
        variant: 'stat-icon',
        statIconLabel: 'Month to date, from QuickBooks',
      },
    ],
    needsYou: summary.needsYou.map((item) => ({
      category: item.kind === 'overdue_invoice' ? 'Overdue invoice' : 'Bill due',
      description: [
        item.name ?? 'Unnamed',
        item.number && `#${item.number}`,
        `due ${dueLabel(item.dueDate)}`,
      ]
        .filter(Boolean)
        .join(' · '),
      amountLabel: money.format(item.amount),
    })),
  };
}
