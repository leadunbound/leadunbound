import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

async function capture(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `test-results/screenshots/pg19/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function check(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${name} ${theme}`);
    await capture(page, `${name}-${theme}`);
  }
  await setTheme(page, 'light');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, `${name} at 375`);
  await capture(page, `${name}-phone`);
  await page.setViewportSize({ width: 1280, height: 800 });
}

// Follows 9-leads, in the same workspace. Every source, address and event here is synthetic.
test('sources, webhooks, the blocklist and retention are managed in settings', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);
  // Writes are limited to 20 a minute for each client, and the earlier files have used some: wait out the minute.
  await page.waitForTimeout(61_000);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Integrations' }).click();
  const source = (name: string) => page.getByRole('region', { name, exact: true });
  const add = source('Add a source');
  const dialog = page.getByRole('dialog');

  // An outside source stays off and says why.
  await add.getByLabel('Name').fill('Synthetic feed');
  await add.getByRole('radio', { name: 'RSS or Atom feed' }).check();
  await add.getByLabel('Address').fill('https://feed.example.test/news.xml');
  await add.getByRole('button', { name: 'Add source' }).click();
  const feed = source('Synthetic feed');
  await expect(feed).toContainText("An owner or admin has not recorded a review of this source's terms.");
  await expect(feed.getByRole('button', { name: 'Switch on: Synthetic feed' })).toBeDisabled();
  await expect(feed.getByRole('button', { name: 'Fetch now: Synthetic feed' })).toBeDisabled();
  await feed.getByRole('button', { name: 'Record terms review: Synthetic feed' }).click();
  await dialog.getByLabel('Date you read the terms').fill('2026-01-15');
  await dialog.getByLabel('Address of the terms').fill('https://feed.example.test/terms');
  await dialog.getByRole('button', { name: 'Record review' }).click();
  await expect(feed).toContainText('This source is not switched on.');
  await feed.getByRole('button', { name: 'Switch on: Synthetic feed' }).click();
  // Live reading stays disabled after the review and the switch.
  await expect(feed).toContainText('Live fetching from this kind of source is disabled');
  await expect(feed.getByRole('button', { name: 'Fetch now: Synthetic feed' })).toBeDisabled();

  await feed.getByRole('button', { name: 'Exclusions: Synthetic feed' }).click();
  await expect(dialog.getByText('No exclusions')).toBeVisible();
  await dialog.getByLabel('Value').fill('synthetic-excluded');
  await dialog.getByRole('button', { name: 'Add exclusion' }).click();
  await expect(dialog.getByText('keyword: synthetic-excluded (0 excluded)')).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove exclusion synthetic-excluded' }).click();
  await expect(dialog.getByText('No exclusions')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  // A webhook secret is shown once, works, and stops working when revoked.
  await add.getByLabel('Name').fill('Synthetic CRM');
  await add.getByRole('radio', { name: 'Webhook' }).check();
  await add.getByRole('button', { name: 'Add source' }).click();
  const crm = source('Synthetic CRM');
  await crm.getByRole('button', { name: 'New secret: Synthetic CRM' }).click();
  await dialog.getByRole('button', { name: 'Issue secret' }).click();
  const secret = await dialog.getByTestId('webhook-secret').innerText();
  const address = await dialog.getByTestId('webhook-address').innerText();
  const send = async (eventId: string) => {
    const body = JSON.stringify({ type: 'signal.received', signal: { title: 'Synthetic webhook notice: we are hiring', url: 'https://crm.example.test/notice' } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${eventId}.${body}`).digest('hex');
    return page.request.post(address, {
      data: Buffer.from(body),
      headers: { 'content-type': 'application/json', 'x-osp-timestamp': timestamp, 'x-osp-event-id': eventId, 'x-osp-signature': `v1=${signature}` },
    });
  };
  expect((await send('browser-1')).ok()).toBe(true);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await crm.getByRole('button', { name: 'New secret: Synthetic CRM' }).click();
  await expect(dialog.getByTestId('webhook-secret')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await crm.getByRole('button', { name: 'Revoke secret: Synthetic CRM' }).click();
  await dialog.getByRole('button', { name: 'Revoke secret' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Secret revoked' })).toBeVisible();
  expect((await send('browser-2')).ok()).toBe(false);
  await check(page, 'integrations');

  // The first-party signal is shown with its source link and how it was typed.
  await page.getByRole('button', { name: 'Countries: Synthetic CRM' }).click();
  const countries = page.getByRole('region', { name: 'Records per country' });
  await expect(countries.getByRole('row', { name: /Unknown 1 \(100%\)/ })).toBeVisible();
  await expectAccessible(page, 'countries dialog');
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await page.goto('/signals');
  const notice = page.getByRole('article', { name: 'Synthetic webhook notice: we are hiring' });
  await expect(notice.getByRole('link', { name: 'Open original source' })).toHaveAttribute('href', 'https://crm.example.test/notice');
  await expect(notice.getByText('Hiring (found by wording rules, not stated by a source; AI classification skipped)')).toBeVisible();
  await expect(notice.getByText('Synthetic CRM')).toBeVisible();
  await page.goto('/settings/integrations');

  // Deleting a source needs the typed confirmation.
  await crm.getByRole('button', { name: 'Delete: Synthetic CRM' }).click();
  await dialog.getByLabel('Type delete to confirm').fill('no');
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Type delete to confirm');
  await dialog.getByLabel('Type delete to confirm').fill('delete');
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Source deleted. Signals deleted: 1; kept: 0.' })).toBeVisible();
  await expect(crm).toHaveCount(0);

  // Privacy: shortening needs the typed confirmation, lengthening does not.
  await page.goto('/settings/privacy');
  const retention = source('Retention');
  const excerpt = retention.getByLabel('Source excerpts (days)');
  await expect(excerpt).toHaveValue('90');
  await excerpt.fill('60');
  await retention.getByRole('button', { name: 'Save periods' }).click();
  await expect(dialog).toContainText('Source excerpts (days): 90 to 60');
  await dialog.getByLabel('Type delete to confirm').fill('no');
  await dialog.getByRole('button', { name: 'Shorten and delete' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Type delete to confirm');
  await dialog.getByLabel('Type delete to confirm').fill('delete');
  await dialog.getByRole('button', { name: 'Shorten and delete' }).click();
  await expect(retention.getByRole('status')).toHaveText('Retention saved');
  await expect(excerpt).toHaveValue('60');
  await excerpt.fill('90');
  await retention.getByRole('button', { name: 'Save periods' }).click();
  await expect(excerpt).toHaveValue('90');
  await expect(dialog).toHaveCount(0);

  const blocklist = source('Blocklist');
  await blocklist.getByLabel('What to block').selectOption('domain');
  await blocklist.getByLabel('Domain').fill('blocked-settings.example.test');
  await blocklist.getByRole('button', { name: 'Block' }).click();
  const remove = blocklist.getByRole('button', { name: 'Remove blocked-settings.example.test from the blocklist' });
  await expect(remove).toBeVisible();
  // The contact 9-leads erased stays listed without its address, and cannot be removed.
  await expect(blocklist.getByRole('row').filter({ hasText: 'Erased address' }).getByRole('button')).toHaveCount(0);
  await check(page, 'privacy');
  await remove.click();
  await dialog.getByRole('button', { name: 'Remove entry' }).click();
  await expect(remove).toHaveCount(0);

  // A member is offered none of this. The role is changed in the browser only.
  // Read once and served as it is: nothing is left in flight for a navigation to abandon.
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { role: string }[] };
  for (const workspace of me.workspaces) workspace.role = 'member';
  await page.route('**/api/v1/me', (route) => route.fulfill({ json: me }));
  for (const path of ['/settings/integrations', '/settings/privacy']) {
    await page.goto(path);
    await expect(page.getByText('Only an owner or admin can manage these settings')).toBeVisible();
    await expect(page.getByRole('button', { name: /Add source|Save periods|Block/ })).toHaveCount(0);
  }
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: 'Integrations' })).toHaveCount(0);
  await page.unroute('**/api/v1/me');
  expect(errors).toEqual([]);
});
