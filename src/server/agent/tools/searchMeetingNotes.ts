import { boundedInt, optionalDate, optionalString } from '@/src/server/agent/tools/input';
import { searchWords } from '@/src/server/shared/searchWords';
import type { AgentTool, Source } from '@/src/server/agent/tools/types';

const SUMMARY_LENGTH = 2000;
const MATCH_RADIUS = 300;
const MAX_MATCHES = 3;

interface Row {
  id: string;
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  sent_at: string | null;
  connected_accounts: { provider: string };
}

// The passages around each keyword, so a quote deep in an hour-long
// transcript reaches the model without sending the whole thing.
export function matchingPassages(body: string, words: string[]): string[] {
  const lower = body.toLowerCase();
  const passages: string[] = [];
  for (const word of words) {
    const at = lower.indexOf(word.toLowerCase());
    if (at === -1) continue;
    const start = Math.max(0, at - MATCH_RADIUS);
    if (passages.some((p) => p.includes(body.slice(at, at + word.length + 20)))) continue;
    passages.push(body.slice(start, at + MATCH_RADIUS));
    if (passages.length === MAX_MATCHES) break;
  }
  return passages;
}

// Meeting notes (Fireflies, Granola) the asker can see, under their own
// session: RLS on messages decides visibility, as it does for email.
export const searchMeetingNotes: AgentTool = {
  name: 'searchMeetingNotes',
  description:
    'Search meeting notes and transcripts (Fireflies, Granola) the asker can see. Every keyword must appear in the title or notes. Returns newest first, with the summary and the transcript passages that match.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Keywords, e.g. "pilot pricing"' },
      after: { type: 'string', description: 'ISO 8601 lower bound on meeting time' },
      before: { type: 'string', description: 'ISO 8601 upper bound on meeting time' },
      limit: { type: 'integer', minimum: 1, maximum: 10 },
    },
  },
  async run(ctx, input) {
    const words = searchWords(optionalString(input, 'query'));
    const after = optionalDate(input, 'after');
    const before = optionalDate(input, 'before');

    let query = ctx.supabase
      .from('messages')
      .select(
        'id, subject, snippet, body_text, sent_at, connected_accounts!inner(provider, account_type)',
      )
      .eq('workspace_id', ctx.workspaceId)
      .eq('connected_accounts.account_type', 'meetings');
    for (const word of words) {
      query = query.or(`subject.ilike.%${word}%,body_text.ilike.%${word}%`);
    }
    if (after) query = query.gte('sent_at', after);
    if (before) query = query.lte('sent_at', before);

    const { data, error } = await query
      .order('sent_at', { ascending: false, nullsFirst: false })
      .limit(boundedInt(input, 'limit', 5, 1, 10))
      .overrideTypes<Row[], { merge: false }>();
    if (error) throw error;

    const rows = data ?? [];
    return {
      data: rows.map((row) => {
        const body = row.body_text ?? '';
        return {
          id: row.id,
          title: row.subject,
          heldAt: row.sent_at,
          summary: body.split('\n\nTranscript\n')[0].slice(0, SUMMARY_LENGTH),
          matches: matchingPassages(body, words),
        };
      }),
      sources: rows.map((row): Source => ({
        kind: 'message',
        id: row.id,
        title: row.subject ?? row.snippet ?? '(meeting)',
        timestamp: row.sent_at,
        provider: row.connected_accounts.provider,
      })),
    };
  },
};
