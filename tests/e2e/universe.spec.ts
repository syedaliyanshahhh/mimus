import { expect, test } from '@playwright/test';
import {
  completeOnboardingOnPage,
  seedConnectedAccount,
  seedInboundMessage,
  signInViaMagicLink,
} from './helpers';

test('an owner of two companies sees both on Universe and opens one', async ({ page }) => {
  const stamp = Date.now();
  const email = `e2e-universe-${stamp}@example.com`;

  await signInViaMagicLink(page, email, { onboard: false });
  await completeOnboardingOnPage(page, `Alpha ${stamp}`);
  const gmail = await seedConnectedAccount(email);
  await seedInboundMessage(gmail, {
    subject: `Lease renewal ${stamp}`,
    fromEmail: 'landlord@example.com',
    fromName: 'Landlord',
  });

  // One company: no Universe tab, and the page sends you to Sky.
  await expect(page.getByRole('link', { name: 'Universe' })).toHaveCount(0);
  await page.goto('/universe');
  await page.waitForURL((url) => url.pathname === '/sky');

  // A second company turns Universe on.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('link', { name: 'Create a new company' }).click();
  await completeOnboardingOnPage(page, `Beta ${stamp}`);

  await page.getByRole('link', { name: 'Universe' }).click();
  await page.waitForURL((url) => url.pathname === '/universe');
  const alpha = page.getByRole('article', { name: `Alpha ${stamp}` });
  await expect(alpha).toBeVisible();
  await expect(page.getByRole('article', { name: `Beta ${stamp}` })).toBeVisible();
  await expect(alpha.getByText(`Lease renewal ${stamp}`)).toBeVisible();
  await expect(alpha.getByText('1 email this week')).toBeVisible();

  // Opening Alpha (Beta is active after creating it) switches to it.
  await alpha.getByRole('button', { name: `Open Alpha ${stamp}` }).click();
  await page.waitForURL((url) => url.pathname === '/sky');
  await page.getByRole('button', { name: 'Account menu' }).click();
  const generals = page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', {
    name: 'General',
  });
  await expect(generals.first()).toHaveAttribute('aria-current', 'true');
});
