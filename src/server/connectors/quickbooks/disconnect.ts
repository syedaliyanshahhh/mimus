import { createServiceClient } from '@/src/db/service';
import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { revokeToken } from '@/src/server/connectors/quickbooks/oauth';
import { decryptToken, pgByteaToBuffer } from '@/src/server/crypto/tokenVault';

// Revokes the grant at Intuit, then deletes the account; its accounting rows,
// snapshots, cash history and secrets go with it by cascade.
export async function disconnectQuickbooksAccount(connectedAccountId: string): Promise<void> {
  const { data: secret } = await createServiceClient()
    .from('connected_account_secrets')
    .select('encrypted_refresh_token, key_version')
    .eq('connected_account_id', connectedAccountId)
    .maybeSingle();

  if (secret?.encrypted_refresh_token && secret.key_version != null) {
    try {
      await revokeToken(
        await decryptToken(
          pgByteaToBuffer(secret.encrypted_refresh_token as string),
          secret.key_version,
        ),
      );
    } catch (err) {
      // The user asked to disconnect: delete our copy even if Intuit is down.
      console.warn(`[disconnectQuickbooksAccount] revoke failed: ${String(err)}`);
    }
  }

  await deleteConnectedAccount(connectedAccountId);
}
