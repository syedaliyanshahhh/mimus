import { createServiceClient } from '@/src/db/service';
import { getWorkspaceActivity } from '@/src/server/workspaces/activity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const NOW = new Date('2026-12-05T12:00:00Z');
const at = (daysAgo: number, hour = 9) =>
  new Date(Date.UTC(2026, 11, 5 - daysAgo, hour)).toISOString();

describe('getWorkspaceActivity', () => {
  let fx: AgentFixture;

  beforeAll(async () => {
    fx = await createAgentFixture('activity');
    const slack = await fx.connect(fx.owner, 'slack', 'slack', 'company');
    const gmail = await fx.connect(fx.alice, 'google', 'email', 'private');
    const row = (account: string, id: string, sentAt: string, extra: object = {}) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: account,
      provider_message_id: id,
      direction: 'inbound',
      sent_at: sentAt,
      ...extra,
    });
    await createServiceClient()
      .from('messages')
      .insert([
        row(slack, 's1', at(0, 8), { snippet: 'ship it' }),
        row(slack, 's2', at(0, 7), { snippet: 'standup notes' }),
        row(slack, 's3', at(2), { snippet: 'older' }),
        row(slack, 's4', at(20), { snippet: 'outside the window' }),
        row(gmail, 'g1', at(0, 11), { subject: 'Private lease' }),
      ])
      .throwOnError();
  });
  afterAll(() => fx.cleanup());

  it('gives the owner daily counts, oldest day first, for what they can see', async () => {
    const supabase = await fx.signIn(fx.owner);
    const activity = await getWorkspaceActivity(supabase, [fx.workspaceId], { days: 7, now: NOW });
    const ws = activity.get(fx.workspaceId)!;

    expect(ws.slack).toEqual({
      total: 3,
      daily: [0, 0, 0, 0, 1, 0, 2],
      lastAt: expect.stringMatching(/^2026-12-05T08:00:00/),
    });
    // Alice's private Gmail is invisible to the owner.
    expect(ws.email).toEqual({ total: 0, daily: [0, 0, 0, 0, 0, 0, 0], lastAt: null });
    expect(ws.recent.map((m) => m.text)).toEqual(['ship it', 'standup notes', 'older']);
  });

  it('counts a member’s own private mail for them', async () => {
    const supabase = await fx.signIn(fx.alice);
    const activity = await getWorkspaceActivity(supabase, [fx.workspaceId], { days: 7, now: NOW });
    const ws = activity.get(fx.workspaceId)!;

    expect(ws.email.total).toBe(1);
    expect(ws.recent[0].text).toBe('Private lease');
  });

  it('returns an empty summary for a workspace with no activity', async () => {
    const supabase = await fx.signIn(fx.owner);
    const other = crypto.randomUUID();
    const activity = await getWorkspaceActivity(supabase, [other], { days: 3, now: NOW });
    expect(activity.get(other)).toEqual({
      email: { total: 0, daily: [0, 0, 0], lastAt: null },
      slack: { total: 0, daily: [0, 0, 0], lastAt: null },
      recent: [],
    });
  });
});
