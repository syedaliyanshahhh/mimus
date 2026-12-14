import { expect, test } from '@playwright/test';
import { addWorkspaceMember, signInViaMagicLink } from './helpers';

test('owner renames the workspace and a department, and the names show up in the app', async ({
  page,
}) => {
  const ownerEmail = `e2e-ws-rename-${Date.now()}@example.com`;
  await signInViaMagicLink(page, ownerEmail);
  await page.goto('/settings/workspace');

  await expect(page.getByRole('heading', { name: 'Workspace' })).toBeVisible();
  await page.getByLabel('Workspace name').fill('Renamed HQ');
  await page.getByLabel('Sales').fill('Revenue');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();

  // Reload: the names came back from the database, not client state.
  await page.reload();
  await expect(page.getByLabel('Workspace name')).toHaveValue('Renamed HQ');
  await expect(page.getByLabel('Revenue')).toHaveValue('Revenue');

  await page.getByRole('button', { name: /account menu/i }).click();
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toContainText('Renamed HQ');

  await page.goto('/canopy/sales');
  await expect(page.getByRole('link', { name: 'Revenue', exact: true })).toBeVisible();
  await expect(page.getByText('Perching on Revenue')).toBeVisible();
});

test('a member sees an owner-only message instead of the form', async ({ page }) => {
  const ownerEmail = `e2e-ws-rename-owner-${Date.now()}@example.com`;
  const memberEmail = `e2e-ws-rename-member-${Date.now()}@example.com`;
  await signInViaMagicLink(page, ownerEmail);
  await addWorkspaceMember(ownerEmail, { email: memberEmail, role: 'member' });

  await page.context().clearCookies();
  await signInViaMagicLink(page, memberEmail);
  await page.goto('/settings/workspace');

  await expect(page.getByText('Only workspace owners can rename the workspace.')).toBeVisible();
  await expect(page.getByLabel('Workspace name')).toHaveCount(0);
});
