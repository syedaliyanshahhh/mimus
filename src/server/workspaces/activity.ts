import type { SupabaseClient } from '@supabase/supabase-js';

// Message activity per workspace for Universe cards and Sky panels. Both
// RPCs (0036) are SECURITY INVOKER, so pass the user's own client: RLS
// decides which accounts are counted.

export interface SourceActivity {
  total: number;
  // One count per UTC day, oldest first, ending today.
  daily: number[];
  lastAt: string | null;
}

export interface WorkspaceActivity {
  email: SourceActivity;
  slack: SourceActivity;
  recent: { id: string; text: string; sentAt: string }[];
}

const RECENT_LIMIT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const EMAIL_PROVIDERS = new Set(['google', 'microsoft']);

const empty = (days: number): SourceActivity => ({
  total: 0,
  daily: Array(days).fill(0),
  lastAt: null,
});

export async function getWorkspaceActivity(
  supabase: SupabaseClient,
  workspaceIds: string[],
  { days, now = new Date() }: { days: number; now?: Date },
): Promise<Map<string, WorkspaceActivity>> {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const since = today - (days - 1) * DAY_MS;

  const [{ data: rows, error }, { data: recent, error: recentError }] = await Promise.all([
    supabase.rpc('activity_daily', {
      p_workspace_ids: workspaceIds,
      p_since: new Date(since).toISOString(),
    }),
    supabase.rpc('recent_messages', { p_workspace_ids: workspaceIds, p_limit: RECENT_LIMIT }),
  ]);
  if (error) throw error;
  if (recentError) throw recentError;

  const result = new Map<string, WorkspaceActivity>(
    workspaceIds.map((id) => [id, { email: empty(days), slack: empty(days), recent: [] }]),
  );
  for (const row of (rows ?? []) as {
    workspace_id: string;
    provider: string;
    day: string;
    messages: number;
    last_at: string;
  }[]) {
    const ws = result.get(row.workspace_id);
    const source = EMAIL_PROVIDERS.has(row.provider)
      ? ws?.email
      : row.provider === 'slack'
        ? ws?.slack
        : undefined;
    if (!source) continue;
    source.daily[(Date.parse(row.day) - since) / DAY_MS] += row.messages;
    source.total += row.messages;
    if (!source.lastAt || Date.parse(row.last_at) > Date.parse(source.lastAt)) {
      source.lastAt = row.last_at;
    }
  }
  for (const row of (recent ?? []) as {
    workspace_id: string;
    id: string;
    subject: string | null;
    snippet: string | null;
    sent_at: string;
  }[]) {
    result.get(row.workspace_id)?.recent.push({
      id: row.id,
      // Slack messages have no subject.
      text: row.subject?.trim() || row.snippet?.trim() || '(no subject)',
      sentAt: row.sent_at,
    });
  }
  return result;
}
