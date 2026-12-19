import { runTool, type ToolContext } from '@/src/server/agent/tools';
import { upsertMessage } from '@/src/server/shared/normalize';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../fixtures';

describe('searchMeetingNotes (user-scoped, real local Supabase)', () => {
  let fx: AgentFixture;
  let alice: ToolContext;
  let aliceNoteId: string;

  beforeAll(async () => {
    fx = await createAgentFixture('Meeting notes tool');
    const aliceNotes = await fx.connect(fx.alice, 'fireflies', 'meetings');
    const bobNotes = await fx.connect(fx.bob, 'granola', 'meetings');
    const aliceEmail = await fx.connect(fx.alice, 'google', 'email');

    const longTranscript = `${'Small talk. '.repeat(400)}Jane Buyer: The pilot budget is 40k.`;
    aliceNoteId = await upsertMessage(fx.workspaceId, aliceNotes, {
      providerMessageId: 'm1',
      subject: 'Acme pilot call',
      snippet: 'Pilot agreed.',
      bodyText: `Summary\nPilot agreed.\n\nTranscript\n${longTranscript}`,
      direction: 'inbound',
      sentAt: '2026-12-10T15:00:00Z',
    });
    await upsertMessage(fx.workspaceId, bobNotes, {
      providerMessageId: 'n1',
      subject: 'Bob private pilot call',
      bodyText: 'Confidential pilot pricing.',
      direction: 'inbound',
      sentAt: '2026-12-11T15:00:00Z',
    });
    await upsertMessage(fx.workspaceId, aliceEmail, {
      providerMessageId: 'e1',
      subject: 'Pilot email, not a meeting',
      bodyText: 'pilot',
      direction: 'inbound',
      sentAt: '2026-12-12T15:00:00Z',
    });

    alice = {
      supabase: await fx.signIn(fx.alice),
      userId: fx.alice.id,
      workspaceId: fx.workspaceId,
      now: new Date('2026-12-19T00:00:00Z'),
    };
  });

  afterAll(async () => {
    await fx.cleanup();
  });

  it('finds only meeting notes the asker can see, with the matching passage', async () => {
    const result = await runTool(
      ['searchMeetingNotes'],
      'searchMeetingNotes',
      { query: 'pilot budget' },
      alice,
    );

    expect(result.isError).toBe(false);
    const data = result.data as { id: string; title: string; summary: string; matches: string[] }[];
    expect(data.map((d) => d.id)).toEqual([aliceNoteId]);
    expect(data[0].title).toBe('Acme pilot call');
    expect(data[0].matches.join(' ')).toContain('The pilot budget is 40k.');
    expect(result.sources).toEqual([
      expect.objectContaining({ kind: 'message', id: aliceNoteId, provider: 'fireflies' }),
    ]);
  });
});
