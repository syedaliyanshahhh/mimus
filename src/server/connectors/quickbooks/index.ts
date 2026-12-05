import { registerConnector } from '@/src/server/connectors/registry';
import { completeQuickbooksConnection } from '@/src/server/connectors/quickbooks/connect';
import { disconnectQuickbooksAccount } from '@/src/server/connectors/quickbooks/disconnect';
import { getAuthUrl, refreshAndStoreTokens } from '@/src/server/connectors/quickbooks/oauth';
import { syncQuickbooksAccount } from '@/src/server/connectors/quickbooks/sync';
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
  // shortcut: webhooks arrive in step 4 (quickbookplan.md); until then the
  // daily cron's full re-sync is the only update path.
  async handleWebhook() {
    return new Response('QuickBooks webhooks are not enabled yet', { status: 404 });
  },
  async poll(connectedAccountId) {
    await syncQuickbooksAccount(connectedAccountId);
  },
  async refreshToken(connectedAccountId) {
    await refreshAndStoreTokens(connectedAccountId);
  },
  async disconnect(connectedAccountId) {
    await disconnectQuickbooksAccount(connectedAccountId);
  },
};

registerConnector(quickbooksConnector);
