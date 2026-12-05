import { getWorkspaceActivity } from '@/src/server/workspaces/activity';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { KpiTile } from './kpi-tile';

const DAYS = 14;

// The owner's email and Slack panels: one per kind of tool they can see
// connected (RLS decides), so Sky adapts to what each owner uses.
export async function ActivityRow({ context }: { context: WorkspaceContext }) {
  if (context.role !== 'owner') return null;

  const [{ data: accounts, error }, activity] = await Promise.all([
    context.supabase
      .from('connected_accounts')
      .select('account_type')
      .eq('workspace_id', context.workspaceId)
      .in('account_type', ['email', 'slack']),
    getWorkspaceActivity(context.supabase, [context.workspaceId], { days: DAYS }),
  ]);
  if (error) throw error;
  const types = new Set((accounts ?? []).map((a) => a.account_type as string));
  const ws = activity.get(context.workspaceId)!;
  const panels = [
    { type: 'email', label: `Email · last ${DAYS} days`, source: ws.email },
    { type: 'slack', label: `Slack · last ${DAYS} days`, source: ws.slack },
  ].filter((panel) => types.has(panel.type));
  if (panels.length === 0) return null;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {panels.map((panel) => (
        <section key={panel.type} aria-label={panel.label}>
          <KpiTile
            tile={{
              id: panel.type,
              label: panel.label,
              value: String(panel.source.total),
              variant: 'sparkline',
              sparklineData: panel.source.daily,
            }}
          />
        </section>
      ))}
    </div>
  );
}
