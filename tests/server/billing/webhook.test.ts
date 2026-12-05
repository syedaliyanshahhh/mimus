import { createServiceClient } from '@/src/db/service';
import { handleStripeWebhookEvent } from '@/src/server/billing/handleStripeWebhookEvent';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

// Signature verification itself is Stripe's own well-tested SDK code and
// needs a real webhook secret to exercise meaningfully -- what's ours to
// test is what happens to workspace_subscriptions once an event has already
// been verified, so these events are hand-built rather than going through
// stripe.webhooks.constructEvent.

describe('handleStripeWebhookEvent', () => {
  const supabase = createServiceClient();

  async function makeWorkspace() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Billing test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Billing test ws' })
      .select('id')
      .single()
      .throwOnError();
    return workspace!.id as string;
  }

  it('a subscription event activates the workspace', async () => {
    const workspaceId = await makeWorkspace();
    const subscriptionId = `sub_${randomUUID()}`;

    await handleStripeWebhookEvent({
      type: 'customer.subscription.created',
      data: {
        object: {
          id: subscriptionId,
          status: 'active',
          current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
          metadata: { workspace_id: workspaceId },
        },
      },
    });

    const { data: subscription } = await supabase
      .from('workspace_subscriptions')
      .select('status, stripe_subscription_item_id')
      .eq('workspace_id', workspaceId)
      .single();

    expect(subscription?.status).toBe('active');
    expect(subscription?.stripe_subscription_item_id).toBe(subscriptionId);
  });

  it('a cancellation event marks the workspace canceled', async () => {
    const workspaceId = await makeWorkspace();
    const subscriptionId = `sub_${randomUUID()}`;

    await handleStripeWebhookEvent({
      type: 'customer.subscription.created',
      data: {
        object: {
          id: subscriptionId,
          status: 'active',
          current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
          metadata: { workspace_id: workspaceId },
        },
      },
    });

    await handleStripeWebhookEvent({
      type: 'customer.subscription.deleted',
      data: { object: { id: subscriptionId, metadata: { workspace_id: workspaceId } } },
    });

    const { data: subscription } = await supabase
      .from('workspace_subscriptions')
      .select('status')
      .eq('workspace_id', workspaceId)
      .single();

    expect(subscription?.status).toBe('canceled');
  });

  it('ignores events with no workspace_id in metadata', async () => {
    await expect(
      handleStripeWebhookEvent({
        type: 'customer.subscription.created',
        data: { object: { id: 'sub_orphan', status: 'active', metadata: {} } },
      }),
    ).resolves.toBeUndefined();
  });
  describe('several subscriptions and out-of-order delivery', () => {
    async function send(
      workspaceId: string,
      type: string,
      id: string,
      status: string | undefined,
      created: number,
    ) {
      await handleStripeWebhookEvent({
        type,
        created,
        data: { object: { id, status, metadata: { workspace_id: workspaceId } } },
      });
    }

    async function stored(workspaceId: string) {
      const { data } = await supabase
        .from('workspace_subscriptions')
        .select('status, stripe_subscription_item_id')
        .eq('workspace_id', workspaceId)
        .single()
        .throwOnError();
      return data!;
    }

    it('cancelling an old subscription keeps the newer active one', async () => {
      const workspaceId = await makeWorkspace();
      await send(workspaceId, 'customer.subscription.created', 'sub_old', 'active', 100);
      await send(workspaceId, 'customer.subscription.created', 'sub_new', 'active', 200);
      await send(workspaceId, 'customer.subscription.deleted', 'sub_old', 'canceled', 300);

      expect(await stored(workspaceId)).toEqual({
        status: 'active',
        stripe_subscription_item_id: 'sub_new',
      });
    });

    it('a late "active" update arriving after the cancellation is ignored', async () => {
      const workspaceId = await makeWorkspace();
      await send(workspaceId, 'customer.subscription.created', 'sub_a', 'active', 100);
      await send(workspaceId, 'customer.subscription.deleted', 'sub_a', 'canceled', 300);
      await send(workspaceId, 'customer.subscription.updated', 'sub_a', 'active', 200);

      expect((await stored(workspaceId)).status).toBe('canceled');
    });

    it('an untracked subscription going past due does not override the live one', async () => {
      const workspaceId = await makeWorkspace();
      await send(workspaceId, 'customer.subscription.created', 'sub_live', 'active', 100);
      await send(workspaceId, 'customer.subscription.updated', 'sub_stray', 'past_due', 200);

      expect(await stored(workspaceId)).toEqual({
        status: 'active',
        stripe_subscription_item_id: 'sub_live',
      });
    });
  });
});
