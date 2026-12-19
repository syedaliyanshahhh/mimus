import { createServiceClient } from '@/src/db/service';
import { upsertMessage, type NormalizedPerson } from '@/src/server/shared/normalize';

// Meeting notes (Fireflies, Granola) are stored as messages rows under an
// account_type 'meetings' account, the way Slack messages are: embedding,
// semantic search and the messages RLS then cover them unchanged.

export interface MeetingNote {
  id: string;
  title: string | null;
  startedAt: string | null;
  shortSummary: string | null;
  // Already formatted (Granola's markdown, or Fireflies' overview + action items).
  summary: string | null;
  transcript: { speaker: string | null; text: string }[];
  organizer?: NormalizedPerson;
  attendees: NormalizedPerson[];
  url: string | null;
}

export function meetingBody(note: MeetingNote): string {
  const transcript = note.transcript
    .map((line) => (line.speaker ? `${line.speaker}: ${line.text}` : line.text))
    .join('\n');
  return [note.summary?.trim(), transcript && `Transcript\n${transcript}`]
    .filter(Boolean)
    .join('\n\n');
}

export async function saveMeetingNote(
  workspaceId: string,
  connectedAccountId: string,
  note: MeetingNote,
): Promise<string> {
  const seen = new Set<string>();
  const attendees = note.attendees.filter((person) => {
    const key = person.email?.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return upsertMessage(workspaceId, connectedAccountId, {
    providerMessageId: note.id,
    subject: note.title ?? undefined,
    snippet: note.shortSummary ?? undefined,
    bodyText: meetingBody(note),
    direction: 'inbound',
    sentAt: note.startedAt ?? undefined,
    from: note.organizer,
    participants: attendees.map((person) => ({ person, role: 'to' as const })),
    // Only the link: the transcript is already in body_text.
    raw: note.url ? { url: note.url } : {},
  });
}

export async function deleteMeetingNote(connectedAccountId: string, providerId: string) {
  await createServiceClient()
    .from('messages')
    .delete()
    .eq('connected_account_id', connectedAccountId)
    .eq('provider_message_id', providerId)
    .throwOnError();
}

export async function readMeetingAccount(connectedAccountId: string) {
  const { data } = await createServiceClient()
    .from('connected_accounts')
    .select('workspace_id, status, last_synced_at, provider_team_id')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  return data as {
    workspace_id: string;
    status: string;
    last_synced_at: string | null;
    provider_team_id: string | null;
  };
}

export async function markMeetingsSynced(connectedAccountId: string, now: Date, backfill: boolean) {
  await createServiceClient()
    .from('connected_accounts')
    .update({
      last_synced_at: now.toISOString(),
      ...(backfill ? { backfill_completed_at: now.toISOString() } : {}),
    })
    .eq('id', connectedAccountId)
    .throwOnError();
}

export const BACKFILL_DAYS = 90;
