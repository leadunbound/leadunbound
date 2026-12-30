import { expect, test } from '@playwright/test';
import { OWNER, PASSWORD, expectAccessible, expectNoPageScroll, screenshot, setTheme, signIn } from './helpers.js';

test('ownership is offered, accepted and handed over, then the first owner leaves', async ({ browser }) => {
  const first = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await first.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, OWNER);
  await page.goto('/settings');
  await page.getByLabel('Email', { exact: true }).fill('successor@example.test');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByTestId('invite-link').textContent();

  const second = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const successor = await second.newPage();
  successor.on('pageerror', (error) => errors.push(error.message));
  await successor.goto(link!);
  await successor.getByLabel('Your name').fill('E2E Successor');
  await successor.getByLabel('Choose a password').fill(PASSWORD);
  await successor.getByRole('button', { name: 'Accept' }).click();
  await expect(successor).toHaveURL(/\/dashboard$/);

  await page.reload();
  await page.getByRole('button', { name: 'Offer ownership to E2E Successor' }).click();
  const offer = page.getByRole('dialog', { name: 'Offer ownership?' });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `offer dialog ${theme}`);
  }
  await setTheme(page, 'light');
  await offer.getByLabel('Your password').fill('not-the-password-at-all');
  await offer.getByRole('button', { name: 'Send offer' }).click();
  await expect(offer.getByRole('alert')).toContainText('not correct');
  await offer.getByLabel('Your password').fill(PASSWORD);
  await offer.getByRole('button', { name: 'Send offer' }).click();
  await expect(offer).toBeHidden();
  await expect(page.getByRole('button', { name: 'Withdraw offer to E2E Successor' })).toBeVisible();

  await successor.goto('/settings');
  await expect(successor.getByRole('button', { name: 'Accept ownership' })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(successor, theme);
    await expectAccessible(successor, `offer card ${theme}`);
    await screenshot(successor, `mobile-ownership-offer-${theme}`);
  }
  await expectNoPageScroll(successor, 'offer at 375');
  await successor.getByRole('button', { name: 'Accept ownership' }).click();
  await expect(successor.getByText('Your role is owner.')).toBeVisible();
  await expect(successor.getByRole('heading', { name: 'Delete workspace' })).toBeVisible();

  // SF-02C: with two Owners, the other one approves the request. It is then cancelled.
  await page.reload();
  await page.getByRole('button', { name: 'Delete workspace…' }).click();
  const deletion = page.getByRole('dialog', { name: 'Delete workspace?' });
  await deletion.getByLabel(/to confirm/).fill('E2E Workspace');
  await deletion.getByLabel('Your password').fill(PASSWORD);
  await deletion.getByRole('button', { name: 'Schedule deletion' }).click();
  await expect(page.getByRole('button', { name: 'Cancel deletion' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve deletion' })).toHaveCount(0);
  await successor.reload();
  const approve = successor.getByRole('button', { name: 'Approve deletion' });
  await expect(approve).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(successor, theme);
    await expectAccessible(successor, `deletion approval ${theme}`);
  }
  await setTheme(successor, 'light');
  await expectNoPageScroll(successor, 'deletion approval at 375');
  await successor.getByLabel('Your password').fill(PASSWORD);
  await approve.click();
  await expect(successor.getByText('A second owner has approved.')).toBeVisible();
  await successor.getByRole('button', { name: 'Cancel deletion' }).click();
  await expect(successor.getByRole('button', { name: 'Cancel deletion' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Remove E2E Successor' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Step down to admin…' }).click();
  await page.getByRole('dialog', { name: 'Step down?' }).getByRole('button', { name: 'Step down' }).click();
  await expect(page.getByText('Your role is admin.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Delete workspace' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Leave workspace…' }).click();
  const leave = page.getByRole('dialog', { name: 'Leave workspace?' });
  await expect(leave.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAccessible(page, 'leave dialog');
  await leave.getByRole('button', { name: 'Leave workspace' }).click();
  // What remains is the workspace whose deletion an earlier test requested and cancelled.
  await expect(page.getByRole('combobox', { name: 'Workspace' }).getByRole('option')).toHaveText(['Second Workspace (owner)']);

  await successor.getByRole('button', { name: 'Leave workspace…' }).click();
  await successor.getByRole('dialog').getByRole('button', { name: 'Leave workspace' }).click();
  await expect(successor.getByRole('alert').filter({ hasText: 'at least one owner' })).toBeVisible();

  await first.close();
  await second.close();
  expect(errors).toEqual([]);
});
