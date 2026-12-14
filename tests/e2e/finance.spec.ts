import { createServiceClient } from '@/src/db/service';
import { expect, test } from '@playwright/test';
import { seedConnectedAccount, signInViaMagicLink, workspaceOf } from './helpers';

const isoDaysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('Canopy Finance shows receivables from QuickBooks and swoops to the invoice’s Ground', async ({
  page,
}) => {
  const stamp = Date.now();
  const email = `e2e-finance-${stamp}@example.com`;
  await signInViaMagicLink(page, email);

  // Without books, Finance keeps the empty state.
  await page.goto('/canopy/finance');
  await expect(page.getByText('Overdue AR')).toHaveCount(0);

  const books = await seedConnectedAccount(email, { provider: 'quickbooks' });
  const { workspaceId } = await workspaceOf(email);
  const { data } = await createServiceClient()
    .from('accounting_records')
    .insert([
      {
        workspace_id: workspaceId,
        connected_account_id: books,
        entity: 'Invoice',
        provider_id: `inv-${stamp}`,
        name: `Acme ${stamp}`,
        number: '1037',
        total: 1500,
        balance: 1500,
        currency: 'USD',
        txn_date: isoDaysAgo(75),
        due_date: isoDaysAgo(45),
        raw: {},
      },
    ])
    .select('id')
    .single()
    .throwOnError();

  await page.reload();
  await expect(page.getByText('Overdue AR')).toBeVisible();
  const column = page.getByRole('region', { name: '31–60 days' });
  const card = column.getByRole('link', { name: new RegExp(`Acme ${stamp}`) });
  await expect(card).toBeVisible();
  await expect(card).toContainText('$1,500');
  await expect(page.getByText(`Acme ${stamp} owes 100% of overdue receivables`)).toBeVisible();

  await card.click();
  await page.waitForURL((url) => url.pathname === `/ground/invoice/${data!.id}`);
  await expect(page.getByRole('heading', { name: `Invoice #1037 · Acme ${stamp}` })).toBeVisible();
  await expect(page.getByText('$1,500 · $1,500 due · Overdue 45 days')).toBeVisible();

  // An id that isn't there (or isn't yours) shows not-found. It streams, so
  // the status is 200 like the other notFound() pages (ask.spec.ts).
  await page.goto(`/ground/invoice/${crypto.randomUUID()}`);
  await expect(page.getByText(/not found|404/i).first()).toBeVisible();
});

test('a connected Stripe account shows MRR on Sky and its payments on Canopy Finance', async ({
  page,
}) => {
  const stamp = Date.now();
  const email = `e2e-stripe-${stamp}@example.com`;
  await signInViaMagicLink(page, email);

  const stripe = await seedConnectedAccount(email, {
    provider: 'stripe',
    externalAccountId: `acct_${stamp}`,
    providerTeamName: 'Acme Payments',
  });
  const { workspaceId } = await workspaceOf(email);
  const record = (entity: string, id: string, fields: object) => ({
    workspace_id: workspaceId,
    connected_account_id: stripe,
    entity,
    provider_id: id,
    currency: 'usd',
    ...fields,
  });
  await createServiceClient()
    .from('accounting_records')
    .insert([
      record('StripeCustomer', `cus_${stamp}`, {
        name: `Ada ${stamp}`,
        txn_date: isoDaysAgo(3),
        raw: {},
      }),
      record('StripeSubscription', `sub_${stamp}`, { total: 1234, raw: { status: 'active' } }),
      record('StripeCharge', `ch_${stamp}`, {
        total: 99,
        txn_date: isoDaysAgo(0),
        counterparty_id: `cus_${stamp}`,
        raw: { status: 'succeeded' },
      }),
    ])
    .throwOnError();

  await page.goto('/sky');
  await expect(page.getByText('MRR', { exact: true })).toBeVisible();
  await expect(page.getByText('$1,234').first()).toBeVisible();

  await page.goto('/canopy/finance');
  const section = page.getByRole('region', { name: 'Stripe' });
  await expect(section.getByText('Active subscriptions')).toBeVisible();
  await expect(section.getByRole('row').filter({ hasText: `Ada ${stamp}` })).toContainText('$99');
});
