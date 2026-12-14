import { Card } from '@/components/ui/card';
import { getInvoiceDetail } from '@/src/server/finance/invoice';
import { getDepartments } from '@/src/server/workspaces/departments';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Breadcrumb } from '../../[dealId]/breadcrumb';
import { PeopleCard } from '../../[dealId]/people-card';
import { TimelineCard } from '../../[dealId]/timeline-card';

export default function GroundInvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <GroundInvoiceContent paramsPromise={params} />
    </Suspense>
  );
}

async function GroundInvoiceContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ invoiceId: string }>;
}) {
  await connection();
  const { invoiceId } = await paramsPromise;
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect(`/sign-in?next=/ground/invoice/${invoiceId}`);

  // Missing and not-allowed look the same, so ids can't be probed.
  const detail = await getInvoiceDetail(context.supabase, invoiceId);
  if (!detail) notFound();
  const department = (await getDepartments(context.supabase, context.workspaceId)).find(
    (d) => d.slug === detail.department,
  );

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb detail={detail} departmentName={department?.name ?? ''} />
      <div>
        <h1 className="text-2xl font-semibold text-ink">{detail.title}</h1>
        <p className="mt-1 text-sm text-ink-muted">
          {detail.amountLabel} · {detail.balanceLabel} · {detail.stageLabel}
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <TimelineCard timeline={detail.timeline} />
        <div className="flex flex-col gap-4">
          <Card variant="dark" showStatusDot className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">Payment history</h2>
            {detail.insightLines.map((line) => (
              <p key={line} className="text-sm text-ink-foreground/80">
                {line}
              </p>
            ))}
          </Card>
          {detail.people.length > 0 && <PeopleCard people={detail.people} />}
        </div>
      </div>
    </div>
  );
}
