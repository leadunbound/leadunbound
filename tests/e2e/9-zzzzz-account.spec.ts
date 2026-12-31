/** DEMO G2: password screens. The mailed links themselves are covered by the integration tests. */
import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, PASSWORD, setTheme, signInPatiently, freshAllowance } from './helpers.js';

const NEW = 'another-long-passphrase';

test('DEMO account: reset request, link pages and password change', async ({ page }) => {
  test.setTimeout(300_000);
  await freshAllowance(page);
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  // The sign-in page has an "Email" field too: typing before this one has replaced it sends nothing.
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'If that address has an account' })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, 'reset request ' + theme);
  }
  await page.goto('/password-reset/confirm#not-a-real-token-at-all');
  await page.getByLabel('New password').fill(NEW);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'not valid or has expired' })).toBeVisible();
  await expectAccessible(page, 'choose a password');
  await page.goto('/verify-email#not-a-real-token-at-all');
  await expect(page.getByRole('button', { name: 'Confirm address' })).toBeVisible();
  await expectAccessible(page, 'verify email');

  await signInPatiently(page, 'successor@example.test');
  await page.goto('/settings');
  const change = async (current: string, next: string) => {
    await page.getByLabel('Current password').fill(current);
    await page.getByLabel('New password').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Password changed' })).toBeVisible();
    await expect(page.getByLabel('Current password')).toHaveValue('');
  };
  await change(PASSWORD, NEW);
  await expectAccessible(page, 'settings account');
  await page.screenshot({ path: 'test-results/account.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'settings account');
  // Left as it was found.
  await change(NEW, PASSWORD);
});
