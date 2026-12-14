import { readVisibleFinance } from '@/src/server/connectors/quickbooks/tool';
import { boundedInt, optionalString } from '@/src/server/agent/tools/input';
import type { AgentTool } from '@/src/server/agent/tools/types';

export const searchFinance: AgentTool = {
  name: 'searchFinance',
  description:
    'Money questions from QuickBooks and Stripe the asker can see. QuickBooks: cash on hand, revenue this month, receivables, overdue and DSO, payables due this week. Stripe (summary.stripe): MRR, active subscriptions, Stripe revenue this month, failed payments in 30 days, balance and next payout. Plus invoices, bills, customers, vendors, Stripe charges, subscriptions and payouts matching keywords (a name or invoice number). Without keywords, lists open invoices and bills. A null figure means that source is not connected.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Customer, vendor or invoice number keywords' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
  },
  async run(ctx, input) {
    const finance = await readVisibleFinance({
      supabase: ctx.supabase,
      askerUserId: ctx.userId,
      workspaceId: ctx.workspaceId,
      query: optionalString(input, 'query'),
      limit: boundedInt(input, 'limit', 20, 1, 50),
      now: ctx.now,
    });
    if (!finance) {
      return {
        data: {
          summary: null,
          records: [],
          note: 'There are no QuickBooks books or Stripe accounts in this workspace that the asker can see.',
        },
        sources: [],
      };
    }
    return {
      data: finance,
      // Invoices have a Ground page to cite; other records don't.
      sources: finance.records
        .filter((record) => record.type === 'Invoice')
        .map((record) => ({
          kind: 'accounting' as const,
          id: record.id,
          title: `Invoice${record.number ? ` #${record.number}` : ''} · ${record.name ?? 'Unnamed customer'}`,
          timestamp: record.txnDate,
          provider: 'quickbooks',
        })),
    };
  },
};
