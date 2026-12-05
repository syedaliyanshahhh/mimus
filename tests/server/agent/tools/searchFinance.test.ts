import { createServiceClient } from '@/src/db/service';
import { runTool, type ToolContext } from '@/src/server/agent/tools';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');

describe('searchFinance tool (real local Supabase)', () => {
  let fx: AgentFixture;
  let owner: ToolContext;
  let alice: ToolContext;
  let invoiceId: string;

  beforeAll(async () => {
    fx = await createAgentFixture('Finance tool');
    // The owner's books are private: only the owner may see them.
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
    const { data } = await createServiceClient()
      .from('accounting_records')
      .insert([
        record('Account', 'a1', { name: 'Checking', account_type: 'Bank', balance: 48200 }),
        record('Invoice', 'i1', {
          name: 'Acme Corp',
          number: '1037',
          total: 900,
          balance: 900,
          txn_date: '2026-10-01',
          due_date: '2026-10-31',
        }),
        record('Invoice', 'i2', {
          name: 'Birch Ltd',
          number: '1038',
          total: 50,
          balance: 50,
          txn_date: '2026-11-20',
          due_date: '2026-12-20',
        }),
      ])
      .select('id, provider_id')
      .throwOnError();
    invoiceId = data!.find((row) => row.provider_id === 'i1')!.id;
    const ctx = async (user: typeof fx.owner) => ({
      supabase: await fx.signIn(user),
      userId: user.id,
      workspaceId: fx.workspaceId,
      now: NOW,
    });
    [owner, alice] = await Promise.all([ctx(fx.owner), ctx(fx.alice)]);
  });
  afterAll(() => fx.cleanup());

  it('gives the owner the money summary and matching invoices, cited', async () => {
    const result = await runTool(['searchFinance'], 'searchFinance', { query: 'acme' }, owner);

    expect(result.isError).toBe(false);
    const data = result.data as {
      summary: { cash: number; overdueReceivables: number; currency: string };
      records: {
        type: string;
        name: string;
        number: string;
        balance: number;
        daysOverdue: number;
      }[];
    };
    expect(data.summary).toMatchObject({ cash: 48200, overdueReceivables: 900, currency: 'USD' });
    expect(data.records).toEqual([
      expect.objectContaining({
        type: 'Invoice',
        name: 'Acme Corp',
        number: '1037',
        balance: 900,
        daysOverdue: 35,
      }),
    ]);
    expect(result.sources).toEqual([
      {
        kind: 'accounting',
        id: invoiceId,
        title: 'Invoice #1037 · Acme Corp',
        timestamp: '2026-10-01',
        provider: 'quickbooks',
      },
    ]);
  });

  it('tells a member asking "what is our cash balance?" nothing from private books', async () => {
    const result = await runTool(
      ['searchFinance'],
      'searchFinance',
      { query: 'cash balance' },
      alice,
    );

    expect(result.isError).toBe(false);
    expect(result.sources).toEqual([]);
    expect(JSON.stringify(result.data)).not.toMatch(/48200|Acme|Checking/);
    expect(result.data).toEqual({
      summary: null,
      records: [],
      note: expect.stringMatching(/no QuickBooks/i),
    });
  });
});
