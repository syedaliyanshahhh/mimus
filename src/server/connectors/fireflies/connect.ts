import { saveApiKeyConnection } from '@/src/server/connectors/apiKeyConnection';
import { firefliesQuery } from '@/src/server/connectors/fireflies/client';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';
import { randomBytes } from 'node:crypto';

// A key pasted from Fireflies → Integrations → Fireflies API. Checked by
// reading its owner; the owner's user_id keys the row so a reconnect with a
// new key reuses it. Mimus generates the webhook signing secret the user
// pastes into Fireflies' webhook settings.
export async function completeFirefliesKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
}): Promise<ConnectedAccountRow[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) throw new Error('Paste your Fireflies API key.');

  const { user } = await firefliesQuery<{
    user: { user_id: string; email: string | null; name: string | null } | null;
  }>(apiKey, 'query { user { user_id email name } }').catch(() => ({ user: null }));
  if (!user?.user_id) {
    throw new Error(
      'Fireflies didn’t accept that key. Copy it again from Fireflies → Integrations → Fireflies API.',
    );
  }

  const row = await saveApiKeyConnection({
    ...params,
    provider: 'fireflies',
    accountType: 'meetings',
    externalAccountId: user.user_id,
    name: user.email ?? user.name,
    apiKey,
    newWebhookSecret: () => randomBytes(32).toString('hex'),
  });
  return [row];
}
