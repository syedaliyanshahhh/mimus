import { createServiceClient } from '@/src/db/service';
import { qboGet } from '@/src/server/connectors/quickbooks/client';
import {
  LISTS,
  type QboRow,
  recordCash,
  refreshReports,
  syncQuickbooksAccount,
  toRecord,
  TRANSACTIONS,
} from '@/src/server/connectors/quickbooks/sync';

// Intuit's CDC limits: it looks back at most 30 days and returns at most
// 1000 changed objects per call.
const CDC_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CDC_MAX_OBJECTS = 1000;

type CdcResponse = {
  CDCResponse?: { QueryResponse?: Record<string, unknown>[] }[];
};

// Applies everything changed since the last sync in one metered call (plus
// the six report calls when reports is true -- the daily run, not webhooks).
// Falls back to the full import when CDC can't cover the gap.
export async function syncQuickbooksChanges(
  connectedAccountId: string,
  now: Date = new Date(),
  { reports = true }: { reports?: boolean } = {},
): Promise<void> {
  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .select('workspace_id, last_synced_at')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  const workspaceId = account!.workspace_id as string;
  const lastSynced = account!.last_synced_at ? new Date(account!.last_synced_at) : null;
  if (!lastSynced || now.getTime() - lastSynced.getTime() > CDC_WINDOW_MS) {
    return syncQuickbooksAccount(connectedAccountId, now);
  }

  const { CDCResponse } = await qboGet<CdcResponse>(connectedAccountId, '/cdc', {
    entities: [...LISTS, ...TRANSACTIONS].join(','),
    changedSince: lastSynced.toISOString(),
  });

  const changes: [string, QboRow[]][] = [];
  for (const response of CDCResponse?.[0]?.QueryResponse ?? []) {
    for (const [entity, rows] of Object.entries(response)) {
      if (Array.isArray(rows)) changes.push([entity, rows as QboRow[]]);
    }
  }
  // A capped answer means some changes weren't returned.
  if (changes.reduce((sum, [, rows]) => sum + rows.length, 0) >= CDC_MAX_OBJECTS) {
    return syncQuickbooksAccount(connectedAccountId, now);
  }

  for (const [entity, rows] of changes) {
    const live = rows.filter((row) => row.status !== 'Deleted');
    const deleted = rows.filter((row) => row.status === 'Deleted').map((row) => row.Id);
    if (live.length) {
      await supabase
        .from('accounting_records')
        .upsert(
          live.map((row) => toRecord(workspaceId, connectedAccountId, entity, row)),
          { onConflict: 'connected_account_id,entity,provider_id' },
        )
        .throwOnError();
    }
    if (deleted.length) {
      await supabase
        .from('accounting_records')
        .update({ deleted_at: now.toISOString() })
        .eq('connected_account_id', connectedAccountId)
        .eq('entity', entity)
        .in('provider_id', deleted)
        .throwOnError();
    }
  }

  if (reports) await refreshReports(connectedAccountId, workspaceId, now);
  await recordCash(connectedAccountId, workspaceId, now);
  await supabase
    .from('connected_accounts')
    .update({ last_synced_at: now.toISOString() })
    .eq('id', connectedAccountId)
    .throwOnError();
}
