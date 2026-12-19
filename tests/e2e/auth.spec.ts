import { expect, test } from '@playwright/test';
import { createServiceClient } from '@/src/db/service';
import { enterCode, latestEmailCode, signIn, TEST_PASSWORD } from './helpers';

const sky = /good morning/i;

test('sign up with an emailed code, then sign back in with the password', async ({ page }) => {
  const email = `e2e-${Date.now()}@example.com`;

  await signIn(page, email);
  await expect(page.getByRole('heading', { name: sky })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: sky })).toBeVisible();

  await page.context().clearCookies();
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('main form').getByRole('alert')).toHaveText(
    /incorrect email or password/i,
  );

  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: sky })).toBeVisible();
});

test('a wrong code is rejected inline and the right one still works', async ({ page }) => {
  const email = `e2e-badcode-${Date.now()}@example.com`;

  await page.goto('/sign-in?mode=sign-up');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText(email)).toBeVisible();
  const code = await latestEmailCode(email, /confirm/i);

  await enterCode(page, code === '000000' ? '111111' : '000000');
  await expect(page.locator('main form').getByRole('alert')).toHaveText(
    /code is wrong or has expired/i,
  );

  await enterCode(page, code);
  await page.waitForURL(/\/accept-terms/);
});

test('signing in before confirming goes to the code step with a fresh code', async ({ page }) => {
  const email = `e2e-unconfirmed-${Date.now()}@example.com`;
  await createServiceClient().auth.admin.createUser({ email, password: TEST_PASSWORD });

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: /check your email/i })).toBeVisible();

  await enterCode(page, await latestEmailCode(email, /confirm/i));
  await page.waitForURL(/\/accept-terms/);
});

test('an existing user without a password sets one with a reset code', async ({ page }) => {
  // Accounts from the magic-link era have no password at all.
  const email = `e2e-reset-${Date.now()}@example.com`;
  await createServiceClient().auth.admin.createUser({ email, email_confirm: true });

  await page.goto('/sign-in');
  await page.getByRole('link', { name: /forgot password/i }).click();
  await expect(page.getByRole('heading', { name: /reset your password/i })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: /send code/i }).click();
  await expect(page.getByText(email)).toBeVisible();

  await page.getByLabel('New password').fill('brand-new-password-1');
  await page.getByLabel('6-digit code').fill(await latestEmailCode(email, /reset/i));
  await page.getByRole('button', { name: /set password/i }).click();
  await page.waitForURL(/\/accept-terms/);

  await page.context().clearCookies();
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('brand-new-password-1');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/\/accept-terms/);
});

test('signing up with an address that already has an account points to sign-in', async ({
  page,
}) => {
  const email = `e2e-taken-${Date.now()}@example.com`;
  await createServiceClient().auth.admin.createUser({ email, email_confirm: true });

  await page.goto('/sign-in?mode=sign-up');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('main form').getByRole('alert')).toHaveText(/already has an account/i);
});
