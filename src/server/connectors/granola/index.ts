import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { syncGranolaAccount, syncGranolaChanges } from '@/src/server/connectors/granola/sync';
import {
  deleteGranolaWebhook,
  handleGranolaWebhook,
} from '@/src/server/connectors/granola/webhook';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

const NO_OAUTH = 'Granola connects with a pasted API key, not OAuth.';

export const granolaConnector: Connector = {
  provider: 'granola',
  capabilities: ['meetings'],
  async getAuthUrl() {
    throw new Error(NO_OAUTH);
  },
  async handleOAuthCallback() {
    throw new Error(NO_OAUTH);
  },
  backfill: syncGranolaAccount,
  handleWebhook: handleGranolaWebhook,
  poll: syncGranolaChanges,
  // An API key doesn't expire.
  async refreshToken() {},
  async disconnect(connectedAccountId) {
    // Best effort: a revoked key can't delete its endpoint, and Granola
    // disables an endpoint that keeps failing. Mimus's copy goes regardless.
    await deleteGranolaWebhook(connectedAccountId).catch((err) =>
      console.error(`Granola webhook delete failed for ${connectedAccountId}`, err),
    );
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(granolaConnector);
