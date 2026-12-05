import { getFinanceSummary, toSkyFinance } from '@/src/server/finance/summary';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { KpiTile } from './kpi-tile';
import { NeedsYouCard } from './needs-you-card';

// The owner's money tiles from QuickBooks. Renders nothing until the owner
// can see some synced books, so Sky adapts to what is connected.
export async function MoneyRow({ context }: { context: WorkspaceContext }) {
  if (context.role !== 'owner') return null;
  const summary = (await getFinanceSummary(context.supabase, [context.workspaceId])).get(
    context.workspaceId,
  );
  if (!summary) return null;
  const { tiles, needsYou } = toSkyFinance(summary);

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {tiles.map((tile) => (
          <KpiTile key={tile.id} tile={tile} />
        ))}
      </div>
      {needsYou.length > 0 && <NeedsYouCard items={needsYou} note="From QuickBooks" />}
    </>
  );
}
