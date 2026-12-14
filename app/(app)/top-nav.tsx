import Link from 'next/link';
import { Suspense } from 'react';
import { MimusLogo } from '@/components/brand/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { AvatarMenu } from './avatar-menu';
import { AskBar } from './ask-bar';
import { ViewToggle } from './view-toggle';
import type { Department } from '@/src/mock';
import {
  ownedWorkspaces,
  type WorkspaceMembership,
} from '@/src/server/workspaces/getCurrentWorkspaceContext';

function Logo() {
  return (
    <Link href="/sky" aria-label="Mimus home" className="text-ink">
      <MimusLogo className="h-[30px] w-auto" />
    </Link>
  );
}

export function TopNav({
  identity,
  pendingApprovals = 0,
  departments,
}: {
  identity: {
    initials: string;
    email: string;
    activeWorkspaceId: string;
    memberships: WorkspaceMembership[];
  } | null;
  pendingApprovals?: number;
  departments?: Department[];
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <Logo />
      <Suspense fallback={<div className="h-9 w-48 rounded-pill bg-paper" />}>
        <ViewToggle showUniverse={!!identity && ownedWorkspaces(identity.memberships).length > 0} />
      </Suspense>
      <div className="flex items-center gap-3">
        <Suspense fallback={<div className="hidden h-8 w-72 rounded-pill bg-paper sm:block" />}>
          <AskBar departments={departments} />
        </Suspense>
        {pendingApprovals > 0 && (
          <Link
            href="/approvals"
            className="inline-flex items-center gap-1.5 rounded-pill bg-accent-soft px-3 py-1 text-sm font-medium text-accent-strong hover:bg-accent-soft/70"
          >
            Approvals
            <span className="rounded-pill bg-accent-strong px-1.5 text-xs text-accent-foreground">
              {pendingApprovals}
            </span>
          </Link>
        )}
        <ThemeToggle />
        {identity ? (
          <AvatarMenu {...identity} />
        ) : (
          <Link
            href="/sign-in"
            className="text-sm font-medium text-accent-strong hover:text-accent"
          >
            Sign in
          </Link>
        )}
      </div>
    </div>
  );
}
