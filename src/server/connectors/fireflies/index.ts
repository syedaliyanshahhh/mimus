import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { syncFirefliesAccount, syncFirefliesChanges } from '@/src/server/connectors/fireflies/sync';
import { handleFirefliesWebhook } from '@/src/server/connectors/fireflies/webhook';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

const NO_OAUTH = 'Fireflies connects with a pasted API key, not OAuth.';

export const firefliesConnector: Connector = {
  provider: 'fireflies',
  capabilities: ['meetings'],
  async getAuthUrl() {
    throw new Error(NO_OAUTH);
  },
  async handleOAuthCallback() {
    throw new Error(NO_OAUTH);
  },
  backfill: syncFirefliesAccount,
  handleWebhook: handleFirefliesWebhook,
  poll: syncFirefliesChanges,
  // An API key doesn't expire.
  async refreshToken() {},
  // Fireflies has no revoke call for a pasted key: the connections page
  // tells the owner to delete the key and webhook in Fireflies too.
  async disconnect(connectedAccountId) {
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(firefliesConnector);
