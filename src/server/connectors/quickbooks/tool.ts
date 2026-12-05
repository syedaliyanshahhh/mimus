import { getReceivables } from '@/src/server/finance/receivables';
import { getFinanceSummary } from '@/src/server/finance/summary';
import { canSeeConnectedAccount } from '@/src/server/permissions/connectedAccounts';
import { searchWords } from '@/src/server/shared/searchWords';
import type { SupabaseClient } from '@supabase/supabase-js';

// The AI's only way into QuickBooks data: stored rows, never Intuit's API
// or tokens. Like slack/tool.ts it re-checks each connection with the RLS
// predicate before reading, and reads under the asker's own session.

export interface FinanceRecord {
  id: string;
  type: string;
  name: string | null;
  number: string | null;
  total: number | null;
  balance: number | null;
  txnDate: string | null;
  dueDate: string | null;
  daysOverdue: number;
}

export interface VisibleFinance {
  summary: {
    currency: string | null;
    cash: number;
    revenueMonthToDate: number | null;
    receivables: number;
    overdueReceivables: number;
    dsoDays: number | null;
    payablesDueIn7Days: number;
  };
  records: FinanceRecord[];
}

const ENTITIES = ['Invoice', 'Bill', 'Customer', 'Vendor'];
const DAY_MS = 24 * 60 * 60 * 1000;

export async function readVisibleFinance(params: {
  supabase: SupabaseClient;
  askerUserId: string;
  workspaceId: string;
  query?: string;
  limit: number;
  now?: Date;
}): Promise<VisibleFinance | null> {
  const { supabase, workspaceId, now = new Date() } = params;
  const { data: accounts, error } = await supabase
    .from('connected_accounts')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('provider', 'quickbooks');
  if (error) throw error;
  const checks = await Promise.all(
    (accounts ?? []).map(async ({ id }) =>
      (await canSeeConnectedAccount(params.askerUserId, id)) ? (id as string) : null,
    ),
  );
  const visible = checks.filter((id): id is string => id !== null);
  if (!visible.length) return null;

  let query = supabase
    .from('accounting_records')
    .select('id, entity, name, number, total, balance, txn_date, due_date')
    .in('connected_account_id', visible)
    .in('entity', ENTITIES);
  const words = searchWords(params.query);
  // Any word may match a name or a number: questions carry words like "overdue".
  if (words.length) {
    query = query.or(words.flatMap((w) => [`name.ilike.%${w}%`, `number.ilike.%${w}%`]).join(','));
  } else {
    query = query.gt('balance', 0);
  }
  const [records, summaries, receivables] = await Promise.all([
    query.order('txn_date', { ascending: false, nullsFirst: false }).limit(params.limit),
    getFinanceSummary(supabase, [workspaceId], now),
    getReceivables(supabase, workspaceId, now),
  ]);
  if (records.error) throw records.error;
  const summary = summaries.get(workspaceId);
  const today = Date.parse(now.toISOString().slice(0, 10));

  return {
    summary: {
      currency: summary?.currency ?? receivables?.currency ?? null,
      cash: summary?.cash ?? 0,
      revenueMonthToDate: summary?.revenueMonthToDate ?? null,
      receivables: receivables?.arOutstanding ?? 0,
      overdueReceivables: receivables?.overdueAr ?? 0,
      dsoDays: receivables?.dso ?? null,
      payablesDueIn7Days: receivables?.apDueIn7Days ?? 0,
    },
    records: (records.data ?? []).map((row) => {
      const balance = row.balance === null ? null : Number(row.balance);
      const overdue =
        row.due_date && balance && (row.entity === 'Invoice' || row.entity === 'Bill')
          ? Math.round((today - Date.parse(row.due_date)) / DAY_MS)
          : 0;
      return {
        id: row.id,
        type: row.entity,
        name: row.name,
        number: row.number,
        total: row.total === null ? null : Number(row.total),
        balance,
        txnDate: row.txn_date,
        dueDate: row.due_date,
        daysOverdue: Math.max(0, overdue),
      };
    }),
  };
}
