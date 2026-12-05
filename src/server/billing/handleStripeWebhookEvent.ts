import { createServiceClient } from '@/src/db/service';

interface StripeSubscriptionLike {
  id: string;
  status?: string;
  current_period_end?: number;
  metadata?: Record<string, string>;
}

export interface StripeWebhookEvent {
  type: string;
  // Unix seconds. Always sent by Stripe; optional so hand-built events work.
  created?: number;
  data: { object: StripeSubscriptionLike };
}

// Skeleton simplification: one Stripe Subscription per workspace (not one
// shared Subscription with a line item per workspace, despite the column
// name) -- the plan's full "company = customer, workspace = item" model can
// land once real pricing/plans exist.
const STATUS_MAP: Record<string, 'active' | 'trialing' | 'past_due' | 'canceled' | 'discounted'> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  canceled: 'canceled',
  unpaid: 'canceled',
  incomplete_expired: 'canceled',
};

const LIVE_STATUSES = new Set(['active', 'trialing']);

export async function handleStripeWebhookEvent(event: StripeWebhookEvent): Promise<void> {
  const subscription = event.data.object;
  const workspaceId = subscription.metadata?.workspace_id;
  if (!workspaceId) {
    return;
  }

  const supabase = createServiceClient();
  const eventAt = event.created ? new Date(event.created * 1000).toISOString() : null;

  // shortcut: read-then-write, so two deliveries racing for one workspace can
  // still interleave; move this into one SQL statement if that ever shows up.
  const { data: current, error: readError } = await supabase
    .from('workspace_subscriptions')
    .select('stripe_subscription_item_id, status, stripe_event_at')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (readError) throw readError;

  if (
    eventAt &&
    current?.stripe_event_at &&
    new Date(eventAt) < new Date(current.stripe_event_at)
  ) {
    return; // older than what we already applied
  }
  const tracked = current?.stripe_subscription_item_id;
  const isOtherSubscription = Boolean(tracked) && tracked !== subscription.id;

  if (
    event.type === 'customer.subscription.created' ||
    event.type === 'customer.subscription.updated'
  ) {
    // A second subscription only takes over when it is live or the tracked
    // one has ended, so a stray past-due one can't lock a paying workspace.
    if (
      isOtherSubscription &&
      current?.status !== 'canceled' &&
      !LIVE_STATUSES.has(subscription.status ?? '')
    ) {
      return;
    }
    const { error } = await supabase.from('workspace_subscriptions').upsert(
      {
        workspace_id: workspaceId,
        plan_id: subscription.metadata?.plan_id ?? null,
        stripe_subscription_item_id: subscription.id,
        status: STATUS_MAP[subscription.status ?? ''] ?? 'past_due',
        current_period_end: subscription.current_period_end
          ? new Date(subscription.current_period_end * 1000).toISOString()
          : null,
        stripe_event_at: eventAt,
      },
      { onConflict: 'workspace_id' },
    );
    if (error) throw error;
    return;
  }

  // Only the subscription we track can cancel the workspace.
  if (event.type === 'customer.subscription.deleted' && !isOtherSubscription) {
    const { error } = await supabase
      .from('workspace_subscriptions')
      .update({ status: 'canceled', stripe_event_at: eventAt })
      .eq('workspace_id', workspaceId)
      .eq('stripe_subscription_item_id', subscription.id);
    if (error) throw error;
  }
}
