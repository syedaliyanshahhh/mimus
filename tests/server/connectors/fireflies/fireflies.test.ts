import { readWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
import { completeFirefliesKeyConnection } from '@/src/server/connectors/fireflies/connect';
import { syncFirefliesAccount, syncFirefliesChanges } from '@/src/server/connectors/fireflies/sync';
import { handleFirefliesWebhook } from '@/src/server/connectors/fireflies/webhook';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockHost, stubVaultEnv } from '../meetingNotes/fixtures';

type Gql = { query: string; variables?: Record<string, unknown> };

const meeting = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `Call ${id}`,
  dateString: '2026-12-10T15:00:00.000Z',
  organizer_email: 'ceo@acme.com',
  transcript_url: `https://app.fireflies.ai/view/${id}`,
  meeting_attendees: [
    { displayName: 'Jane Buyer', email: 'jane@buyer.com', name: 'Jane Buyer' },
    { displayName: null, email: 'ceo@acme.com', name: 'Ceo' },
  ],
  summary: {
    overview: 'Agreed on a pilot starting in January.',
    short_summary: 'Pilot agreed.',
    action_items: 'Send the pilot contract by Friday',
  },
  sentences: [
    { speaker_name: 'Jane Buyer', text: 'We want to start the pilot in January.' },
    { speaker_name: 'Ceo', text: 'Great, I will send the contract.' },
  ],
  ...overrides,
});

describe('Fireflies connector', () => {
  const fx = makeFixtureFactory();
  let calls: Gql[];
  let auths: (string | null)[];
  let transcripts: ReturnType<typeof meeting>[];
  let keyIsValid: boolean;

  beforeEach(() => {
    stubVaultEnv();
    calls = [];
    auths = [];
    keyIsValid = true;
    transcripts = [meeting('m1'), meeting('m2', { dateString: '2026-12-11T15:00:00.000Z' })];
    mockHost('api.fireflies.ai', async (url, init) => {
      expect(url.pathname).toBe('/graphql');
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as Gql;
      calls.push(body);
      auths.push(new Headers(init?.headers).get('authorization'));
      if (!keyIsValid) {
        return Response.json(
          { errors: [{ message: 'Invalid API key', extensions: { code: 'auth_failed' } }] },
          { status: 401 },
        );
      }
      if (/\buser\s*\{/.test(body.query)) {
        return Response.json({
          data: { user: { user_id: 'ff-user-1', email: 'ceo@acme.com', name: 'Ceo' } },
        });
      }
      if (/transcripts\s*\(/.test(body.query)) {
        const skip = Number(body.variables?.skip ?? 0);
        return Response.json({ data: { transcripts: transcripts.slice(skip, skip + 50) } });
      }
      if (/transcript\s*\(/.test(body.query)) {
        const found = transcripts.find((t) => t.id === body.variables?.id) ?? null;
        return Response.json({ data: { transcript: found } });
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function connect() {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [row] = await completeFirefliesKeyConnection({
      workspaceId,
      userId,
      apiKey: ' ff-key-good ',
    });
    return { workspaceId, userId, row };
  }

  it('stores a pasted key, encrypted, as a private meetings connection with a webhook secret', async () => {
    const { row } = await connect();
    expect(row).toMatchObject({
      provider: 'fireflies',
      account_type: 'meetings',
      visibility: 'private',
      external_account_id: 'ff-user-1',
      provider_team_name: 'ceo@acme.com',
      status: 'connected',
    });
    expect(auths[0]).toBe('Bearer ff-key-good');
    const { data: secret } = await fx.supabase
      .from('connected_account_secrets')
      .select('encrypted_access_token')
      .eq('connected_account_id', row.id)
      .single()
      .throwOnError();
    expect(secret!.encrypted_access_token).not.toContain('ff-key-good');
    expect(await readWebhookSecret(row.id)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reconnecting reuses the row and keeps the webhook secret', async () => {
    const { workspaceId, userId, row } = await connect();
    const secret = await readWebhookSecret(row.id);
    const [again] = await completeFirefliesKeyConnection({ workspaceId, userId, apiKey: 'k2' });
    expect(again.id).toBe(row.id);
    expect(await readWebhookSecret(row.id)).toBe(secret);
  });

  it('refuses a key Fireflies rejects, without saving anything', async () => {
    keyIsValid = false;
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeFirefliesKeyConnection({ workspaceId, userId, apiKey: 'bad' }),
    ).rejects.toThrow(/Fireflies didn’t accept that key/);
    const { count } = await fx.supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId);
    expect(count).toBe(0);
  });

  it('imports each meeting as one message with summary, action items, transcript and attendees', async () => {
    const { row } = await connect();
    await syncFirefliesAccount(row.id);

    const listCall = calls.find((c) => /transcripts\s*\(/.test(c.query))!;
    expect(listCall.variables).toMatchObject({ mine: true, skip: 0 });
    expect(typeof listCall.variables?.fromDate).toBe('string');

    const messages = await fx.messagesOf(row.id);
    expect(messages).toHaveLength(2);
    const [first] = messages;
    expect(first).toMatchObject({
      provider_message_id: 'm1',
      subject: 'Call m1',
      snippet: 'Pilot agreed.',
      raw: { url: 'https://app.fireflies.ai/view/m1' },
    });
    expect(first.body_text).toContain('Agreed on a pilot starting in January.');
    expect(first.body_text).toContain('Send the pilot contract by Friday');
    expect(first.body_text).toContain('Jane Buyer: We want to start the pilot in January.');
    expect(new Date(first.sent_at!).toISOString()).toBe('2026-12-10T15:00:00.000Z');
    expect(first.from_person).toMatchObject({ email: 'ceo@acme.com' });
    const emails = (first.message_participants as unknown as { people: { email: string } }[])
      .map((p) => p.people.email)
      .sort();
    expect(emails).toEqual(['ceo@acme.com', 'jane@buyer.com']);

    const account = await fx.account(row.id);
    expect(account.backfill_completed_at).toBeTruthy();
    expect(account.last_synced_at).toBeTruthy();
  });

  it('a poll re-reads recent meetings and re-embeds one whose summary changed', async () => {
    const { row } = await connect();
    await syncFirefliesAccount(row.id);
    const [m1] = await fx.messagesOf(row.id);
    await fx.supabase
      .from('content_chunks')
      .insert({
        workspace_id: (await fx.account(row.id)).workspace_id,
        connected_account_id: row.id,
        message_id: m1.id,
        chunk_index: 0,
        content: 'old',
        embedding: `[${Array(1536).fill(0.01).join(',')}]`,
      })
      .throwOnError();

    transcripts[0] = meeting('m1', {
      summary: { overview: 'Pilot moved to February.', short_summary: 'Moved.', action_items: '' },
    });
    calls = [];
    await syncFirefliesChanges(row.id);

    const listCall = calls.find((c) => /transcripts\s*\(/.test(c.query))!;
    const from = Date.parse(String(listCall.variables?.fromDate));
    expect(Date.now() - from).toBeGreaterThan(24 * 60 * 60 * 1000);
    const [updated] = await fx.messagesOf(row.id);
    expect(updated.body_text).toContain('Pilot moved to February.');
    const { count } = await fx.supabase
      .from('content_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('message_id', m1.id);
    expect(count).toBe(0);
  });

  it('a rejected key during sync marks the account for reconnecting', async () => {
    const { row } = await connect();
    keyIsValid = false;
    await expect(syncFirefliesAccount(row.id)).rejects.toThrow();
    expect((await fx.account(row.id)).status).toBe('needs_reauth');
  });

  describe('webhook', () => {
    const sign = (secret: string, body: string) =>
      `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const deliver = (accountId: string, body: string, signature?: string) =>
      handleFirefliesWebhook(
        new Request(`https://mimus.test/api/webhooks/fireflies?account=${accountId}`, {
          method: 'POST',
          headers: signature ? { 'x-hub-signature': signature } : {},
          body,
        }),
      );

    it('a correctly signed meeting.transcribed imports that meeting', async () => {
      const { row } = await connect();
      const secret = (await readWebhookSecret(row.id))!;
      const body = JSON.stringify({ event: 'meeting.transcribed', meeting_id: 'm2', timestamp: 1 });

      const response = await deliver(row.id, body, sign(secret, body));

      expect(response.status).toBe(200);
      const messages = await fx.messagesOf(row.id);
      expect(messages.map((m) => m.provider_message_id)).toEqual(['m2']);
    });

    it('rejects a missing, wrong, or other-account signature', async () => {
      const { row } = await connect();
      const other = await connect();
      const otherSecret = (await readWebhookSecret(other.row.id))!;
      const body = JSON.stringify({ event: 'meeting.transcribed', meeting_id: 'm1' });

      expect((await deliver(row.id, body)).status).toBe(401);
      expect((await deliver(row.id, body, 'sha256=deadbeef')).status).toBe(401);
      expect((await deliver(row.id, body, sign(otherSecret, body))).status).toBe(401);
      expect((await deliver('00000000-0000-0000-0000-000000000000', body, 'x')).status).toBe(401);
      expect(await fx.messagesOf(row.id)).toHaveLength(0);
    });
  });
});
