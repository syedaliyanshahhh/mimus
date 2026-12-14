import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { shortDate, stripeMoney, type StripeSummary } from '@/src/server/finance/stripe';

// Canopy for the finance department, from Stripe: revenue tiles, recent
// payments, newest customers and payouts on the way. Read-only.
export function StripeView({ summary }: { summary: StripeSummary }) {
  const money = stripeMoney(summary.currency);
  const tiles = [
    ['MRR', money.format(summary.mrr)],
    ['Active subscriptions', String(summary.activeSubscriptions)],
    ['Revenue this month', money.format(summary.revenueMonthToDate)],
    ['Failed payments, 30 days', String(summary.failedPayments30d)],
    ['Available balance', money.format(summary.balanceAvailable)],
    ['Pending balance', money.format(summary.balancePending)],
  ];

  return (
    <section aria-label="Stripe" className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold text-ink">Stripe</h2>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        {tiles.map(([label, value]) => (
          <Card key={label} className="flex flex-col gap-2">
            <p className="text-sm text-ink-muted">{label}</p>
            <p className="text-2xl font-semibold text-ink">{value}</p>
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <Card>
          <h3 className="mb-3 font-semibold text-ink">Recent payments</h3>
          {summary.recentPayments.length === 0 ? (
            <p className="text-sm text-ink-muted">No payments yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-ink-muted">
                <tr>
                  <th className="pb-2 font-medium">Customer</th>
                  <th className="pb-2 font-medium">Date</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-muted">
                {summary.recentPayments.map((payment) => (
                  <tr key={payment.id}>
                    <td className="py-2 text-ink">{payment.customer ?? 'Unnamed customer'}</td>
                    <td className="py-2 text-ink-muted">
                      {payment.date ? shortDate(payment.date) : '—'}
                    </td>
                    <td className="py-2">
                      <Badge variant={payment.status === 'failed' ? 'danger-soft' : 'accent-soft'}>
                        {payment.status ?? 'unknown'}
                      </Badge>
                    </td>
                    <td className="py-2 text-right text-ink">{money.format(payment.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <h3 className="mb-3 font-semibold text-ink">Payouts on the way</h3>
            {summary.upcomingPayouts.length === 0 ? (
              <p className="text-sm text-ink-muted">No payouts in transit.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line-muted text-sm">
                {summary.upcomingPayouts.map((payout) => (
                  <li key={payout.id} className="flex justify-between py-2">
                    <span className="text-ink-muted">
                      {payout.arrivalDate ? `Arrives ${shortDate(payout.arrivalDate)}` : 'Pending'}
                    </span>
                    <span className="text-ink">{money.format(payout.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <h3 className="mb-3 font-semibold text-ink">Newest customers</h3>
            {summary.customers.length === 0 ? (
              <p className="text-sm text-ink-muted">No customers yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line-muted text-sm">
                {summary.customers.map((customer) => (
                  <li key={customer.id} className="flex justify-between gap-3 py-2">
                    <span className="truncate text-ink">{customer.name ?? customer.id}</span>
                    {customer.since && (
                      <span className="shrink-0 text-ink-muted">{shortDate(customer.since)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </section>
  );
}
