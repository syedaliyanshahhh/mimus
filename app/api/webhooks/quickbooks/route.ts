import { parseQuickbooksWebhook, syncQuickbooksRealms } from '@/src/server/connectors/bootstrap';
import { after } from 'next/server';

// Room for the change syncs that run after the reply.
export const maxDuration = 300;

// Intuit expects a quick 200; the change sync (one CDC call per company)
// runs after the reply. Kept thin: the logic and tests live in
// src/server/connectors/quickbooks/webhook.ts.
export async function POST(request: Request) {
  const realms = await parseQuickbooksWebhook(request);
  if (!realms) return new Response('invalid signature', { status: 401 });
  after(() =>
    syncQuickbooksRealms(realms).catch((err) =>
      console.error('QuickBooks webhook sync failed', err),
    ),
  );
  return new Response(null, { status: 200 });
}
