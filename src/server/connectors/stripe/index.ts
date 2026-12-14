import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { registerConnector } from '@/src/server/connectors/registry';
import { completeStripeConnection } from '@/src/server/connectors/stripe/connect';
import { getAuthUrl, refreshAndStoreTokens } from '@/src/server/connectors/stripe/oauth';
import { syncStripeAccount, syncStripeChanges } from '@/src/server/connectors/stripe/sync';
import type { Connector } from '@/src/server/connectors/types';

export const stripeConnector: Connector = {
  provider: 'stripe',
  capabilities: ['payments'],
  getAuthUrl,
  async handleOAuthCallback(params) {
    return completeStripeConnection({
      workspaceId: params.workspaceId,
      userId: params.userId,
      code: params.code,
    });
  },
  async backfill(connectedAccountId) {
    await syncStripeAccount(connectedAccountId);
  },
  // shortcut: no webhooks, so data is up to a day old (daily poll); add an
  // app webhook endpoint if owners need same-day numbers.
  async handleWebhook() {
    return new Response('not found', { status: 404 });
  },
  async poll(connectedAccountId) {
    await syncStripeChanges(connectedAccountId);
  },
  async refreshToken(connectedAccountId) {
    await refreshAndStoreTokens(connectedAccountId);
  },
  // Stripe Apps have no revoke endpoint: this deletes Mimus's copy (rows
  // cascade), and the connections page tells the owner to uninstall the
  // app in Stripe to end access there too.
  async disconnect(connectedAccountId) {
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(stripeConnector);
