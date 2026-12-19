import { createServiceClient } from '@/src/db/service';
import { readWebhookSecret, storeWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
import { granolaRequestForAccount } from '@/src/server/connectors/granola/client';
import { syncGranolaNote } from '@/src/server/connectors/granola/sync';
import { readMeetingAccount } from '@/src/server/connectors/meetingNotes';
import { createHmac, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Same replay window as Calendly's and Slack's signature checks.
const MAX_CLOCK_SKEW_SECONDS = 5 * 60;

// One personal-scope endpoint per account, at ?account=<id>, registered
// through Granola's API so the user has nothing to set up. Its id is kept
// in provider_team_id (not watch_channel_id, which would stop the daily
// safety-net poll). Granola only delivers to HTTPS, so local dev skips it.
export async function registerGranolaWebhook(connectedAccountId: string, origin: string) {
  if (!origin.startsWith('https://')) return;
  const account = await readMeetingAccount(connectedAccountId);
  if (account.provider_team_id) return;

  const url = new URL('/api/webhooks/granola', origin);
  url.searchParams.set('account', connectedAccountId);
  const endpoint = await granolaRequestForAccount<{ id: string; signing_secret: string }>(
    connectedAccountId,
    '/v1/webhook-endpoints',
    {
      method: 'POST',
      body: {
        url: url.toString(),
        scopes: ['personal'],
        events: ['note.generated', 'note.edited'],
      },
    },
  );
  await storeWebhookSecret(connectedAccountId, endpoint.signing_secret);
  await createServiceClient()
    .from('connected_accounts')
    .update({ provider_team_id: endpoint.id })
    .eq('id', connectedAccountId)
    .throwOnError();
}

export async function deleteGranolaWebhook(connectedAccountId: string) {
  const { provider_team_id: endpointId } = await readMeetingAccount(connectedAccountId);
  if (!endpointId) return;
  await granolaRequestForAccount(
    connectedAccountId,
    `/v1/webhook-endpoints/${encodeURIComponent(endpointId)}`,
    { method: 'DELETE' },
  );
}

// Standard Webhooks: HMAC-SHA256 over "id.timestamp.body", keyed by the
// base64 part of the whsec_ secret; the header may list several v1 signatures.
export function verifyGranolaSignature(secret: string, headers: Headers, rawBody: string) {
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  const signatures = headers.get('webhook-signature');
  if (!id || !timestamp || !signatures) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > MAX_CLOCK_SKEW_SECONDS) {
    return false;
  }
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = Buffer.from(
    createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64'),
  );
  return signatures.split(' ').some((entry) => {
    const [version, signature] = entry.split(',', 2);
    const actual = Buffer.from(signature ?? '');
    return (
      version === 'v1' && actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  });
}

export async function handleGranolaWebhook(request: Request): Promise<Response> {
  const accountId = new URL(request.url).searchParams.get('account') ?? '';
  const rawBody = await request.text();
  const secret = UUID.test(accountId) ? await readWebhookSecret(accountId) : null;
  if (!secret || !verifyGranolaSignature(secret, request.headers, rawBody)) {
    return new Response('invalid signature', { status: 401 });
  }

  const payload = JSON.parse(rawBody) as { note_id?: string };
  if (!payload.note_id || (await readMeetingAccount(accountId)).status !== 'connected') {
    return new Response(null, { status: 200 });
  }
  // Inline, within Granola's 15 s window; a failure returns 500 and Granola retries.
  await syncGranolaNote(accountId, payload.note_id);
  return new Response(null, { status: 200 });
}
