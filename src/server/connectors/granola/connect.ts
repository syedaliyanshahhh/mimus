import { saveApiKeyConnection } from '@/src/server/connectors/apiKeyConnection';
import { granolaRequest } from '@/src/server/connectors/granola/client';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';

// A personal API key from Granola → Settings → Connect → API keys (Business
// and Enterprise plans). Granola has no "who am I" call, so the owner of
// the first note names the account.
export async function completeGranolaKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
}): Promise<ConnectedAccountRow[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) throw new Error('Paste your Granola API key.');

  const page = await granolaRequest<{ notes: { owner?: { email?: string } }[] }>(
    apiKey,
    '/v1/notes',
    { params: { page_size: '1' } },
  ).catch(() => null);
  if (!page) {
    throw new Error(
      'Granola didn’t accept that key. API keys need a Granola Business or Enterprise plan.',
    );
  }
  const email = page.notes[0]?.owner?.email ?? null;

  const row = await saveApiKeyConnection({
    ...params,
    provider: 'granola',
    accountType: 'meetings',
    // shortcut: a key with no notes yet can't be told apart from another;
    // read the owner from a later note if two empty keys ever collide.
    externalAccountId: email ?? 'granola-api-key',
    name: email,
    apiKey,
  });
  return [row];
}
