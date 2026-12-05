import { createServiceClient } from '@/src/db/service';
import { getBotClient } from '@/src/server/connectors/slack/installations';
import { normalizeSlackMessage } from '@/src/server/connectors/slack/messages';
import { verifySlackSignature } from '@/src/server/connectors/slack/signature';
import { upsertMessage } from '@/src/server/shared/normalize';
import type { MessageElement } from '@slack/web-api/dist/types/response/ConversationsHistoryResponse';

const INGESTED_EVENT_TYPES = new Set(['message', 'app_mention']);

// Slack's own channel_type values on a message event -- 'channel'
// (public) and 'group' (private) only. 'im'/'mpim' should never actually
// reach here, since the bot has no im:history/mpim:history scope and no
// such event subscription exists, but this filter is kept as defense in
// depth matching the "no DMs" requirement already enforced at the OAuth
// scope layer (see oauth.test.ts).
const ALLOWED_CHANNEL_TYPES = new Set(['channel', 'group']);

interface SlackEventPayload extends MessageElement {
  type?: string;
  channel?: string;
  channel_type?: string;
  // message_changed carries the edited message; message_deleted the ts it removed.
  message?: MessageElement;
  deleted_ts?: string;
}

interface SlackEventBody {
  type?: string;
  challenge?: string;
  team_id?: string;
  event?: SlackEventPayload;
}

// Resolves which of our own connected members can actually see this
// channel, via that Slack workspace's own bot token -- the one place this
// connector reads with something other than a member's own token,
// because membership has to be known *before* any member-scoped action
// makes sense. The member-scoped guarantee lives in what gets written
// afterward: a message is only ever upserted into a connected_account
// whose own external_account_id came back in this member list.
async function membersOfChannel(teamId: string, channelId: string): Promise<Set<string>> {
  const bot = await getBotClient(teamId);
  const members = new Set<string>();
  let cursor: string | undefined;
  do {
    const { members: page, response_metadata } = await bot.conversations.members({
      channel: channelId,
      cursor,
      limit: 200,
    });
    for (const id of page ?? []) members.add(id);
    cursor = response_metadata?.next_cursor || undefined;
  } while (cursor);
  return members;
}

async function ingestChannelEvent(teamId: string, event: SlackEventPayload): Promise<void> {
  if (!event.channel || !event.ts) return;
  if (event.channel_type && !ALLOWED_CHANNEL_TYPES.has(event.channel_type)) return;

  const supabase = createServiceClient();
  const { data: accounts, error } = await supabase
    .from('connected_accounts')
    .select('id, workspace_id, external_account_id')
    .eq('provider', 'slack')
    .eq('provider_team_id', teamId)
    .eq('status', 'connected');
  if (error) throw error;
  if (!accounts?.length) return;

  // A deletion needs no membership check: remove it wherever we stored it.
  if (event.subtype === 'message_deleted') {
    if (!event.deleted_ts) return;
    await supabase
      .from('messages')
      .delete()
      .in(
        'connected_account_id',
        accounts.map((account) => account.id),
      )
      .eq('provider_message_id', `${event.channel}:${event.deleted_ts}`)
      .throwOnError();
    return;
  }
  // An edit arrives as a wrapper whose own ts is new; the edited message
  // keeps the original ts, so upserting it updates the stored row.
  const message = event.subtype === 'message_changed' ? event.message : event;
  if (!message?.ts) return;

  // A team whose install predates per-team bot tokens (or whose last
  // member just disconnected) has no stored token. Skip rather than throw:
  // a 5xx makes Slack retry an event that can never succeed.
  let members: Set<string>;
  try {
    members = await membersOfChannel(teamId, event.channel);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('No Slack installation for team')) {
      console.warn(`Skipping Slack event: ${err.message}`);
      return;
    }
    throw err;
  }
  const normalized = normalizeSlackMessage(event.channel, message);

  for (const account of accounts) {
    if (!members.has(account.external_account_id as string)) continue;
    await upsertMessage(account.workspace_id as string, account.id as string, normalized);
  }
}

export async function handleSlackEvent(request: Request): Promise<Response> {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    throw new Error('SLACK_SIGNING_SECRET is not configured');
  }

  const rawBody = await request.text();
  const timestamp = request.headers.get('x-slack-request-timestamp');
  const signature = request.headers.get('x-slack-signature');
  if (!verifySlackSignature({ signingSecret, timestamp, signature, rawBody })) {
    return new Response('invalid signature', { status: 401 });
  }

  const body = JSON.parse(rawBody) as SlackEventBody;

  // Must be answered within 3 seconds with the raw challenge value, no
  // signature-independent fallback -- this is how Slack confirms the
  // endpoint before ever enabling real event delivery to it.
  if (body.type === 'url_verification') {
    return Response.json({ challenge: body.challenge });
  }

  if (
    body.type === 'event_callback' &&
    body.team_id &&
    body.event?.type &&
    INGESTED_EVENT_TYPES.has(body.event.type)
  ) {
    await ingestChannelEvent(body.team_id, body.event);
  }

  return new Response(null, { status: 204 });
}
