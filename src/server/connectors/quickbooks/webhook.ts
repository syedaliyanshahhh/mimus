import { createServiceClient } from '@/src/db/service';
import { syncQuickbooksChanges } from '@/src/server/connectors/quickbooks/cdc';
import { createHmac, timingSafeEqual } from 'node:crypto';

// Verifies Intuit's signature (base64 HMAC-SHA256 of the raw body, keyed by
// the app's webhook verifier token) and returns the QuickBooks companies
// (realm ids) that changed, each once. Null means the signature is wrong.
// Intuit's CloudEvents format: a JSON array, realm id in intuitaccountid.
export async function parseQuickbooksWebhook(request: Request): Promise<string[] | null> {
  const verifierToken = process.env.QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN;
  if (!verifierToken) throw new Error('QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN is not configured');

  const raw = await request.text();
  const given = Buffer.from(request.headers.get('intuit-signature') ?? '', 'base64');
  const expected = createHmac('sha256', verifierToken).update(raw).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const events: unknown = JSON.parse(raw);
  const realms = (Array.isArray(events) ? events : [])
    .map((event) => (event as { intuitaccountid?: unknown })?.intuitaccountid)
    .filter((realm): realm is string => typeof realm === 'string');
  return [...new Set(realms)];
}

// One CDC call per changed company (no reports: the daily run refreshes
// those). Each company is synced on its own, so one failure doesn't stop
// the rest. Companies still in their first import are left to it.
export async function syncQuickbooksRealms(
  realms: string[],
): Promise<{ synced: string[]; failed: string[] }> {
  const synced: string[] = [];
  const failed: string[] = [];
  if (!realms.length) return { synced, failed };

  const { data: accounts } = await createServiceClient()
    .from('connected_accounts')
    .select('id')
    .eq('provider', 'quickbooks')
    .eq('status', 'connected')
    .in('provider_team_id', realms)
    .not('backfill_completed_at', 'is', null)
    .throwOnError();

  for (const account of accounts ?? []) {
    try {
      await syncQuickbooksChanges(account.id, new Date(), { reports: false });
      synced.push(account.id);
    } catch (err) {
      console.error(`QuickBooks change sync failed for account ${account.id}`, err);
      failed.push(account.id);
    }
  }
  return { synced, failed };
}
