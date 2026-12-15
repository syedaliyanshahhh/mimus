import { expect, test } from '@playwright/test';

const RELEASES = 'https://github.com/syedaliyanshahhh/mimus/releases/latest/download';

test('the desktop download page is public and links to the latest release', async ({ page }) => {
  await page.goto('/download');
  await expect(page).toHaveURL(/\/download$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Mimus for desktop' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download for Mac' })).toHaveAttribute(
    'href',
    `${RELEASES}/Mimus.dmg`,
  );
  await expect(page.getByRole('link', { name: 'Download for Windows' })).toHaveAttribute(
    'href',
    `${RELEASES}/Mimus-setup.exe`,
  );
  await expect(page.getByRole('link', { name: 'Back to Mimus' })).toHaveAttribute('href', '/');
});

test('the public footer links to the desktop download page', async ({ page }) => {
  await page.goto('/privacy');
  await expect(
    page.getByRole('contentinfo').getByRole('link', { name: 'Desktop app' }),
  ).toHaveAttribute('href', '/download');
});
