import { readWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
import { completeGranolaKeyConnection } from '@/src/server/connectors/granola/connect';
import { granolaConnector } from '@/src/server/connectors/granola';
import { syncGranolaAccount, syncGranolaChanges } from '@/src/server/connectors/granola/sync';
import {
  handleGranolaWebhook,
  registerGranolaWebhook,
} from '@/src/server/connectors/granola/webhook';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFixtureFactory, mockHost, stubVaultEnv } from '../meetingNotes/fixtures';

type ListItem = {
  id: string;
  title: string;
  owner: { name: string; email: string };
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

const SIGNING_SECRET = `whsec_${Buffer.from('granola-signing-key-32-bytes-long!').toString('base64')}`;

const fullNote = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  object: 'note',
  title: `Granola ${id}`,
  owner: { name: 'Ceo', email: 'ceo@acme.com' },
  created_at: '2026-12-10T15:00:00Z',
  updated_at: '2026-12-10T16:00:00Z',
  web_url: `https://notes.granola.ai/d/${id}`,
  calendar_event: { scheduled_start_time: '2026-12-10T15:00:00Z' },
  attendees: [
    { name: 'Jane Buyer', email: 'jane@buyer.com' },
    { name: 'Ceo', email: 'ceo@acme.com' },
  ],
  summary_text: 'Pricing agreed at $2k/month.',
  summary_markdown: '## Summary\nPricing agreed at $2k/month.\n\n## Next steps\n- Send order form',
  transcript: [
    { speaker: { source: 'speaker', name: 'Jane Buyer' }, text: 'Two thousand a month works.' },
    { speaker: { source: 'microphone' }, text: 'Perfect, I will send the order form.' },
  ],
  ...overrides,
});

describe('Granola connector', () => {
  const fx = makeFixtureFactory();
  let list: ListItem[];
  let notes: Record<string, ReturnType<typeof fullNote>>;
  let tooLarge: Set<string>;
  let keyIsValid: boolean;
  let requests: {
    method: string;
    path: string;
    search: string;
    body: unknown;
    auth: string | null;
  }[];

  const item = (id: string, overrides: Partial<ListItem> = {}): ListItem => ({
    id,
    title: `Granola ${id}`,
    owner: { name: 'Ceo', email: 'ceo@acme.com' },
    created_at: '2026-12-10T15:00:00Z',
    updated_at: '2026-12-10T16:00:00Z',
    deleted_at: null,
    ...overrides,
  });

  beforeEach(() => {
    stubVaultEnv();
    keyIsValid = true;
    requests = [];
    tooLarge = new Set();
    list = [item('not_1'), item('not_2')];
    notes = { not_1: fullNote('not_1'), not_2: fullNote('not_2') };
    mockHost('public-api.granola.ai', (url, init) => {
      const method = init?.method ?? 'GET';
      requests.push({
        method,
        path: url.pathname,
        search: url.search,
        body: init?.body ? JSON.parse(String(init.body)) : null,
        auth: new Headers(init?.headers).get('authorization'),
      });
      if (!keyIsValid) {
        return Response.json({ code: 'INVALID_API_KEY', message: 'nope' }, { status: 401 });
      }
      if (method === 'POST' && url.pathname === '/v1/webhook-endpoints') {
        return Response.json(
          { id: 'whe_abcdefghijklmn', object: 'webhook_endpoint', signing_secret: SIGNING_SECRET },
          { status: 201 },
        );
      }
      if (method === 'DELETE' && url.pathname === '/v1/webhook-endpoints/whe_abcdefghijklmn') {
        return Response.json({ id: 'whe_abcdefghijklmn', deleted: true });
      }
      if (url.pathname === '/v1/notes') {
        const pageSize = Number(url.searchParams.get('page_size'));
        const start = Number(url.searchParams.get('cursor') ?? 0);
        const page = list.slice(start, start + pageSize);
        const hasMore = start + pageSize < list.length;
        return Response.json({
          notes: page,
          hasMore,
          cursor: hasMore ? String(start + pageSize) : null,
        });
      }
      const transcriptPage = url.pathname.match(/^\/v1\/notes\/(\w+)\/transcript$/);
      if (transcriptPage) {
        const all = notes[transcriptPage[1]].transcript;
        const start = Number(url.searchParams.get('cursor') ?? 0);
        const hasMore = start + 1 < all.length;
        return Response.json({
          transcript: all.slice(start, start + 1),
          hasMore,
          cursor: hasMore ? String(start + 1) : null,
        });
      }
      const one = url.pathname.match(/^\/v1\/notes\/(\w+)$/);
      if (one) {
        const id = one[1];
        if (url.searchParams.get('include') === 'transcript' && tooLarge.has(id)) {
          return Response.json({ code: 'TRANSCRIPT_TOO_LARGE' }, { status: 413 });
        }
        return Response.json(
          url.searchParams.get('include') === 'transcript'
            ? notes[id]
            : { ...notes[id], transcript: null },
        );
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
    const [row] = await completeGranolaKeyConnection({
      workspaceId,
      userId,
      apiKey: ' grn_good ',
    });
    return { workspaceId, userId, row };
  }

  it('stores a pasted key as a private meetings connection named by the key owner', async () => {
    const { row } = await connect();
    expect(row).toMatchObject({
      provider: 'granola',
      account_type: 'meetings',
      visibility: 'private',
      external_account_id: 'ceo@acme.com',
      provider_team_name: 'ceo@acme.com',
      status: 'connected',
    });
    expect(requests[0]).toMatchObject({
      method: 'GET',
      path: '/v1/notes',
      auth: 'Bearer grn_good',
    });
  });

  it('refuses a key Granola rejects, without saving anything', async () => {
    keyIsValid = false;
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeGranolaKeyConnection({ workspaceId, userId, apiKey: 'grn_bad' }),
    ).rejects.toThrow(/Granola didn’t accept that key/);
    const { count } = await fx.supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId);
    expect(count).toBe(0);
  });

  it('imports every note across pages as one message each', async () => {
    list = Array.from({ length: 32 }, (_, i) => item(`not_${i}`));
    notes = Object.fromEntries(list.map((n) => [n.id, fullNote(n.id)]));
    const { row } = await connect();
    await syncGranolaAccount(row.id);

    const messages = await fx.messagesOf(row.id);
    expect(messages).toHaveLength(32);
    const m = messages.find((x) => x.provider_message_id === 'not_1')!;
    expect(m).toMatchObject({
      subject: 'Granola not_1',
      snippet: 'Pricing agreed at $2k/month.',
      raw: { url: 'https://notes.granola.ai/d/not_1' },
    });
    expect(m.body_text).toContain('- Send order form');
    expect(m.body_text).toContain('Jane Buyer: Two thousand a month works.');
    expect(m.body_text).toContain('Ceo: Perfect, I will send the order form.');
    expect(new Date(m.sent_at!).toISOString()).toBe('2026-12-10T15:00:00.000Z');
    expect((await fx.account(row.id)).backfill_completed_at).toBeTruthy();
  }, 30_000);

  it('falls back to paging the transcript when it is too large to inline', async () => {
    tooLarge.add('not_2');
    const { row } = await connect();
    await syncGranolaAccount(row.id);
    const m = (await fx.messagesOf(row.id)).find((x) => x.provider_message_id === 'not_2')!;
    expect(m.body_text).toContain('Two thousand a month works.');
    expect(m.body_text).toContain('I will send the order form.');
  });

  it('a poll asks only for notes updated since the last sync and drops deleted ones', async () => {
    const { row } = await connect();
    await syncGranolaAccount(row.id);
    const lastSynced = (await fx.account(row.id)).last_synced_at as string;

    list = [item('not_1', { deleted_at: '2026-12-12T00:00:00Z' })];
    requests = [];
    await syncGranolaChanges(row.id);

    const listCall = requests.find((r) => r.path === '/v1/notes')!;
    const updatedAfter = new URLSearchParams(listCall.search).get('updated_after')!;
    expect(Date.parse(updatedAfter)).toBeLessThanOrEqual(Date.parse(lastSynced));
    expect((await fx.messagesOf(row.id)).map((m) => m.provider_message_id)).toEqual(['not_2']);
  });

  it('a rejected key during sync marks the account for reconnecting', async () => {
    const { row } = await connect();
    keyIsValid = false;
    await expect(syncGranolaAccount(row.id)).rejects.toThrow();
    expect((await fx.account(row.id)).status).toBe('needs_reauth');
  });

  describe('webhooks', () => {
    it('registers a personal endpoint for this account and stores its secret', async () => {
      const { row } = await connect();
      await registerGranolaWebhook(row.id, 'https://app.mimus.test');

      const post = requests.find((r) => r.method === 'POST')!;
      expect(post.body).toEqual({
        url: `https://app.mimus.test/api/webhooks/granola?account=${row.id}`,
        scopes: ['personal'],
        events: ['note.generated', 'note.edited'],
      });
      expect((await fx.account(row.id)).provider_team_id).toBe('whe_abcdefghijklmn');
      expect(await readWebhookSecret(row.id)).toBe(SIGNING_SECRET);

      // A reconnect doesn't register a second endpoint.
      requests = [];
      await registerGranolaWebhook(row.id, 'https://app.mimus.test');
      expect(requests).toEqual([]);
    });

    it('skips registration on a non-HTTPS origin (local dev), leaving the poll', async () => {
      const { row } = await connect();
      await registerGranolaWebhook(row.id, 'http://127.0.0.1:3000');
      expect(requests.filter((r) => r.method === 'POST')).toEqual([]);
    });

    function signed(
      accountId: string,
      body: string,
      { secret = SIGNING_SECRET, ts = Date.now() } = {},
    ) {
      const id = 'msg_1';
      const timestamp = String(Math.floor(ts / 1000));
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
      const sig = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
      return new Request(`https://mimus.test/api/webhooks/granola?account=${accountId}`, {
        method: 'POST',
        headers: {
          'webhook-id': id,
          'webhook-timestamp': timestamp,
          'webhook-signature': `v1,bogus v1,${sig}`,
        },
        body,
      });
    }

    it('a correctly signed note.generated imports that note', async () => {
      const { row } = await connect();
      await registerGranolaWebhook(row.id, 'https://app.mimus.test');
      const body = JSON.stringify({
        event_type: 'note.generated',
        note_id: 'not_2',
        event_id: 'e1',
      });
      const response = await handleGranolaWebhook(signed(row.id, body));
      expect(response.status).toBe(200);
      expect((await fx.messagesOf(row.id)).map((m) => m.provider_message_id)).toEqual(['not_2']);
    });

    it('rejects a wrong secret, a stale timestamp, and an unknown account', async () => {
      const { row } = await connect();
      await registerGranolaWebhook(row.id, 'https://app.mimus.test');
      const body = JSON.stringify({ event_type: 'note.generated', note_id: 'not_2' });
      const wrong = `whsec_${Buffer.from('another-secret').toString('base64')}`;
      expect((await handleGranolaWebhook(signed(row.id, body, { secret: wrong }))).status).toBe(
        401,
      );
      expect(
        (await handleGranolaWebhook(signed(row.id, body, { ts: Date.now() - 10 * 60 * 1000 })))
          .status,
      ).toBe(401);
      expect(
        (await handleGranolaWebhook(signed('00000000-0000-0000-0000-000000000000', body))).status,
      ).toBe(401);
      expect(await fx.messagesOf(row.id)).toHaveLength(0);
    });

    it('disconnecting deletes the Granola endpoint and the imported notes', async () => {
      const { row } = await connect();
      await registerGranolaWebhook(row.id, 'https://app.mimus.test');
      await syncGranolaAccount(row.id);
      await granolaConnector.disconnect(row.id);
      expect(
        requests.some(
          (r) => r.method === 'DELETE' && r.path === '/v1/webhook-endpoints/whe_abcdefghijklmn',
        ),
      ).toBe(true);
      expect(await fx.messagesOf(row.id)).toHaveLength(0);
    });
  });
});
