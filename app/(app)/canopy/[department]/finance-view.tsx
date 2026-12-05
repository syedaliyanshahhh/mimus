import Link from 'next/link';
import { Card } from '@/components/ui/card';
import { SwoopPill } from '@/components/ui/swoop-pill';
import {
  AGING_BUCKETS,
  agingBucket,
  largestOverdue,
  type Receivables,
} from '@/src/server/finance/receivables';

// Canopy for the finance department, from QuickBooks: receivables tiles,
// an aging board of open invoices, and one plain-numbers insight.
export function FinanceView({ receivables }: { receivables: Receivables }) {
  const money = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: receivables.currency ?? 'USD',
    maximumFractionDigits: 0,
  });
  const top = largestOverdue(receivables.invoices);
  const tiles = [
    ['AR outstanding', money.format(receivables.arOutstanding)],
    ['Overdue AR', money.format(receivables.overdueAr)],
    ['DSO, 90 days', receivables.dso === null ? '—' : `${receivables.dso} days`],
    ['AP due in 7 days', money.format(receivables.apDueIn7Days)],
  ];

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(([label, value]) => (
          <Card key={label} className="flex flex-col gap-2">
            <p className="text-sm text-ink-muted">{label}</p>
            <p className="text-2xl font-semibold text-ink">{value}</p>
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 xl:grid-cols-5">
          {AGING_BUCKETS.map((bucket) => {
            const invoices = receivables.invoices.filter(
              (invoice) => agingBucket(invoice.daysOverdue) === bucket.id,
            );
            return (
              <section
                key={bucket.id}
                aria-label={bucket.label}
                className="flex flex-col gap-3 rounded-card bg-paper p-3"
              >
                <div className="flex items-baseline justify-between px-1">
                  <h3 className="font-semibold text-ink">{bucket.label}</h3>
                  <span className="text-sm text-ink-muted">
                    {money.format(invoices.reduce((sum, invoice) => sum + invoice.balance, 0))}
                  </span>
                </div>
                {invoices.map((invoice) => (
                  <Link
                    key={invoice.id}
                    href={`/ground/invoice/${invoice.id}`}
                    className={`block rounded-card border bg-paper-raised p-4 transition-colors ${
                      invoice.daysOverdue > 60
                        ? 'border-accent'
                        : 'border-line-muted hover:border-ink'
                    }`}
                  >
                    <p className="font-semibold text-ink">
                      {invoice.customer ?? 'Unnamed customer'}
                    </p>
                    <p className="mt-1 text-sm text-ink-muted">
                      {money.format(invoice.balance)}
                      {invoice.number && ` · #${invoice.number}`}
                      {invoice.daysOverdue > 0 && ` · ${invoice.daysOverdue} days overdue`}
                    </p>
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
        <Card variant="dark" showStatusDot className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Mimus on Finance</h2>
          {top ? (
            <>
              <p className="text-sm text-ink-foreground/80">
                {top.customer} owes {Math.round(top.share * 100)}% of overdue receivables (
                {money.format(top.amount)}).
              </p>
              <SwoopPill direction="down" tone="accent" href={`/ground/invoice/${top.invoiceId}`}>
                Swoop to {top.customer}
              </SwoopPill>
            </>
          ) : (
            <p className="text-sm text-ink-foreground/80">
              No overdue invoices. Nothing urgent here.
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
