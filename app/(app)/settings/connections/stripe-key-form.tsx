'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { connectStripeWithKey, type StripeKeyState } from './actions';

// Paste-a-key Stripe connection. A restricted key with read-only
// permissions is all Mimus needs; it never writes to Stripe.
export function StripeKeyForm() {
  const [state, formAction, pending] = useActionState<StripeKeyState, FormData>(
    connectStripeWithKey,
    { error: null, connected: false },
  );

  return (
    <form action={formAction} className="flex flex-col gap-2 border-t border-line-muted pt-4">
      <label className="flex flex-col gap-1 text-sm font-medium text-ink">
        Connect Stripe with an API key
        <span className="text-xs font-normal text-ink-muted">
          In Stripe, open Developers → API keys → Create restricted key, and give it Read access to
          Balance, Charges, Customers, Invoices, Subscriptions, Payouts and Events.
        </span>
        <input
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          placeholder="rk_live_…"
          className="w-full rounded-md border border-line-muted bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none"
        />
      </label>
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Connecting…' : 'Connect with key'}
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.connected && !pending && (
        <p className="text-sm text-ink-muted">
          Connected. Your Stripe data is importing and shows on Sky and Canopy → Finance in a
          minute.
        </p>
      )}
    </form>
  );
}
