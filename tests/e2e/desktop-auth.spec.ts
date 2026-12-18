import { expect, test } from '@playwright/test';
import { DESKTOP_UA_MARKER } from '@/src/lib/desktop';
import { signIn } from './helpers';

// The desktop app (desktop/) is a webview with this marker in its user
// agent. Codes are typed into the page, so it signs in in-place: no system
// browser and no mimus:// handoff.
test.describe('desktop sign-in', () => {
  test.use({ userAgent: `Mozilla/5.0 AppleWebKit/537.36 ${DESKTOP_UA_MARKER}/0.1.0` });

  test('signs up with a code inside the webview and lands on Sky', async ({ page }) => {
    await signIn(page, `e2e-desktop-${Date.now()}@example.com`);
    await expect(page).toHaveURL(/\/sky$/);
    await expect(page.getByRole('heading', { name: /good morning/i })).toBeVisible();
  });
});
