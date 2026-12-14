import { getFinanceSummary, toSkyFinance } from '@/src/server/finance/summary';
import { getStripeSummary, toSkyStripe } from '@/src/server/finance/stripe';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { KpiTile } from './kpi-tile';
import { NeedsYouCard } from './needs-you-card';

// The owner's money tiles from QuickBooks and Stripe. Renders nothing until
// the owner can see some synced data, so Sky adapts to what is connected.
export async function MoneyRow({ context }: { context: WorkspaceContext }) {
  if (context.role !== 'owner') return null;
  const [books, stripe] = await Promise.all([
    getFinanceSummary(context.supabase, [context.workspaceId]),
    getStripeSummary(context.supabase, [context.workspaceId]),
  ]);
  const booksSummary = books.get(context.workspaceId);
  const stripeSummary = stripe.get(context.workspaceId);
  const sources = [
    booksSummary && { note: 'From QuickBooks', ...toSkyFinance(booksSummary) },
    stripeSummary && { note: 'From Stripe', ...toSkyStripe(stripeSummary) },
  ].filter((source) => !!source);
  if (!sources.length) return null;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {sources.flatMap(({ tiles }) => tiles.map((tile) => <KpiTile key={tile.id} tile={tile} />))}
      </div>
      {sources.map(
        ({ note, needsYou }) =>
          needsYou.length > 0 && <NeedsYouCard key={note} items={needsYou} note={note} />,
      )}
    </>
  );
}
