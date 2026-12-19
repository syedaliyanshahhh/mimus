import {
  GranolaError,
  granolaPages,
  granolaRequestForAccount,
} from '@/src/server/connectors/granola/client';
import {
  BACKFILL_DAYS,
  deleteMeetingNote,
  markMeetingsSynced,
  readMeetingAccount,
  saveMeetingNote,
  type MeetingNote,
} from '@/src/server/connectors/meetingNotes';

const LIST_PAGE_SIZE = '30'; // Granola's maximum
const TRANSCRIPT_PAGE_SIZE = '100';
// Overlap so a note edited while the last poll ran isn't missed.
const POLL_OVERLAP_MS = 5 * 60 * 1000;

interface ListItem {
  id: string;
  deleted_at: string | null;
}

interface TranscriptLine {
  speaker?: { source?: string; name?: string | null } | null;
  text: string;
}

interface Note {
  id: string;
  title: string | null;
  owner?: { name?: string | null; email?: string | null } | null;
  created_at: string;
  web_url?: string | null;
  calendar_event?: { scheduled_start_time?: string | null } | null;
  attendees?: { name?: string | null; email?: string | null }[] | null;
  summary_text?: string | null;
  summary_markdown?: string | null;
  transcript?: TranscriptLine[] | null;
}

// Granola marks the note-taker's own audio "microphone"; that's the owner.
function speakerName(line: TranscriptLine, note: Note) {
  return (
    line.speaker?.name ??
    (line.speaker?.source === 'microphone' ? (note.owner?.name ?? null) : null)
  );
}

export function toMeetingNote(note: Note, transcript: TranscriptLine[]): MeetingNote {
  return {
    id: note.id,
    title: note.title,
    startedAt: note.calendar_event?.scheduled_start_time ?? note.created_at,
    shortSummary: note.summary_text?.slice(0, 500) ?? null,
    summary: note.summary_markdown ?? note.summary_text ?? null,
    transcript: transcript.map((line) => ({ speaker: speakerName(line, note), text: line.text })),
    organizer: note.owner?.email
      ? { email: note.owner.email, displayName: note.owner.name ?? undefined }
      : undefined,
    attendees: (note.attendees ?? []).map((a) => ({
      email: a.email ?? undefined,
      displayName: a.name ?? undefined,
    })),
    url: note.web_url ?? null,
  };
}

async function fetchNote(connectedAccountId: string, noteId: string): Promise<MeetingNote> {
  const path = `/v1/notes/${encodeURIComponent(noteId)}`;
  try {
    const note = await granolaRequestForAccount<Note>(connectedAccountId, path, {
      params: { include: 'transcript' },
    });
    return toMeetingNote(note, note.transcript ?? []);
  } catch (err) {
    // A long meeting's transcript is too big to inline: page through it.
    if (!(err instanceof GranolaError && err.status === 413)) throw err;
    const note = await granolaRequestForAccount<Note>(connectedAccountId, path);
    const lines: TranscriptLine[] = [];
    for await (const page of granolaPages<TranscriptLine>(
      connectedAccountId,
      `${path}/transcript`,
      'transcript',
      { page_size: TRANSCRIPT_PAGE_SIZE },
    )) {
      lines.push(...page);
    }
    return toMeetingNote(note, lines);
  }
}

export async function syncGranolaNote(connectedAccountId: string, noteId: string) {
  const account = await readMeetingAccount(connectedAccountId);
  await saveMeetingNote(
    account.workspace_id,
    connectedAccountId,
    await fetchNote(connectedAccountId, noteId),
  );
}

async function importNotes(
  connectedAccountId: string,
  filter: Record<string, string>,
  backfill: boolean,
) {
  const now = new Date();
  const account = await readMeetingAccount(connectedAccountId);
  for await (const page of granolaPages<ListItem>(connectedAccountId, '/v1/notes', 'notes', {
    ...filter,
    page_size: LIST_PAGE_SIZE,
  })) {
    for (const item of page) {
      if (item.deleted_at) {
        await deleteMeetingNote(connectedAccountId, item.id);
      } else {
        await saveMeetingNote(
          account.workspace_id,
          connectedAccountId,
          await fetchNote(connectedAccountId, item.id),
        );
      }
    }
  }
  await markMeetingsSynced(connectedAccountId, now, backfill);
}

// The first import: the last 90 days. Idempotent, so resume-backfills can rerun it.
export async function syncGranolaAccount(connectedAccountId: string) {
  const since = new Date(Date.now() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
  await importNotes(connectedAccountId, { created_after: since.toISOString() }, true);
}

export async function syncGranolaChanges(connectedAccountId: string) {
  const { last_synced_at } = await readMeetingAccount(connectedAccountId);
  const since = last_synced_at
    ? new Date(Date.parse(last_synced_at) - POLL_OVERLAP_MS)
    : new Date(Date.now() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
  await importNotes(connectedAccountId, { updated_after: since.toISOString() }, false);
}
