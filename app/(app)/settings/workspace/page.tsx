import { getDepartments } from '@/src/server/workspaces/departments';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { WorkspaceNamesForm } from './workspace-names-form';

export default function WorkspaceSettingsPage() {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <WorkspaceSettingsContent />
    </Suspense>
  );
}

async function WorkspaceSettingsContent() {
  await connection();
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    redirect('/sign-in?next=/settings/workspace');
  }

  if (context.role !== 'owner') {
    return (
      <Card>
        <h1 className="mb-2 text-2xl font-semibold text-ink">Workspace</h1>
        <p className="text-sm text-ink-muted">Only workspace owners can rename the workspace.</p>
      </Card>
    );
  }

  const departments = await getDepartments(context.supabase, context.workspaceId);

  return (
    <Card>
      <h1 className="mb-4 text-2xl font-semibold text-ink">Workspace</h1>
      <WorkspaceNamesForm workspaceName={context.workspaceName} departments={departments} />
    </Card>
  );
}
