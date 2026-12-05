import { createServiceClient } from '@/src/db/service';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Stripe is a paid external API, so it's mocked at our own client factory.
const createCustomer = vi.fn();
const createSession = vi.fn();
vi.mock('@/src/server/billing/stripe', () => ({
  createStripeClient: () => ({
    customers: { create: createCustomer },
    checkout: { sessions: { create: createSession } },
  }),
}));

const { createCheckoutSession } = await import('@/src/server/billing/createCheckoutSession');

describe('createCheckoutSession', () => {
  const supabase = createServiceClient();
  const companyIds: string[] = [];

  afterEach(async () => {
    createCustomer.mockReset();
    createSession.mockReset();
    if (companyIds.length) {
      await supabase.from('companies').delete().in('id', companyIds);
      companyIds.length = 0;
    }
  });

  async function makeWorkspace() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Checkout test co' })
      .select('id')
      .single()
      .throwOnError();
    companyIds.push(company!.id);
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Checkout test ws' })
      .select('id')
      .single()
      .throwOnError();
    return { companyId: company!.id as string, workspaceId: workspace!.id as string };
  }

  const params = (ids: { companyId: string; workspaceId: string }) => ({
    ...ids,
    planId: 'starter',
    priceId: 'price_123',
    successUrl: 'https://app.example.com/billing?checkout=success',
    cancelUrl: 'https://app.example.com/billing?checkout=canceled',
  });

  it('creates the Stripe customer with a per-company idempotency key', async () => {
    const ids = await makeWorkspace();
    createCustomer.mockResolvedValue({ id: 'cus_1' });
    createSession.mockResolvedValue({ url: 'https://checkout.stripe.com/c/1' });

    await Promise.all([createCheckoutSession(params(ids)), createCheckoutSession(params(ids))]);

    for (const call of createCustomer.mock.calls) {
      expect(call[1]).toEqual({ idempotencyKey: `customer:company:${ids.companyId}` });
    }
  });

  it('refuses a second checkout while the workspace already has a live subscription', async () => {
    const ids = await makeWorkspace();
    await supabase
      .from('workspace_subscriptions')
      .insert({
        workspace_id: ids.workspaceId,
        status: 'active',
        stripe_subscription_item_id: 'sub_1',
      })
      .throwOnError();

    await expect(createCheckoutSession(params(ids))).rejects.toThrow(
      /already has an active subscription/,
    );
    expect(createSession).not.toHaveBeenCalled();
  });
});
