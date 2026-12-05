import { registerConnector } from '@/src/server/connectors/registry';
import { completeQuickbooksConnection } from '@/src/server/connectors/quickbooks/connect';
import { disconnectQuickbooksAccount } from '@/src/server/connectors/quickbooks/disconnect';
import { getAuthUrl, refreshAndStoreTokens } from '@/src/server/connectors/quickbooks/oauth';
import { syncQuickbooksChanges } from '@/src/server/connectors/quickbooks/cdc';
import { syncQuickbooksAccount } from '@/src/server/connectors/quickbooks/sync';
import {
  parseQuickbooksWebhook,
  syncQuickbooksRealms,
} from '@/src/server/connectors/quickbooks/webhook';
import type { Connector } from '@/src/server/connectors/types';

export const quickbooksConnector: Connector = {
  provider: 'quickbooks',
  capabilities: ['accounting'],
  getAuthUrl,
  async handleOAuthCallback(params) {
    return completeQuickbooksConnection({
      workspaceId: params.workspaceId,
      userId: params.userId,
      code: params.code,
      realmId: params.realmId ?? '',
    });
  },
  async backfill(connectedAccountId) {
    await syncQuickbooksAccount(connectedAccountId);
  },
  // The route (app/api/webhooks/quickbooks) syncs in after(); this inline
  // version only satisfies the shared interface.
  async handleWebhook(req) {
    const realms = await parseQuickbooksWebhook(req);
    if (!realms) return new Response('invalid signature', { status: 401 });
    await syncQuickbooksRealms(realms);
    return new Response(null, { status: 200 });
  },
  // The daily catch-up: changes since the last sync, plus fresh reports.
  async poll(connectedAccountId) {
    await syncQuickbooksChanges(connectedAccountId);
  },
  async refreshToken(connectedAccountId) {
    await refreshAndStoreTokens(connectedAccountId);
  },
  async disconnect(connectedAccountId) {
    await disconnectQuickbooksAccount(connectedAccountId);
  },
};

registerConnector(quickbooksConnector);
