import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

async function capture(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  // The viewport only: a feed of many entries makes a very tall image.
  await page.screenshot({ path: `test-results/screenshots/pg10/${name}.png`, animations: 'disabled' });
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

// Runs last, over what the earlier files did. Every record is synthetic.
test('the activity screen pages and filters what happened, and hides managers\u2019 events from a member', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);
  // Writes are limited to 20 a minute for each client, and the earlier files have used some: wait out the minute.
  await page.waitForTimeout(61_000);

  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string; name: string }[] };
  const workspace = me.workspaces.find((item) => item.name === 'E2E Workspace')!;
  const base = `/api/v1/workspaces/${workspace.id}`;
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${base}${path}`, { data, headers });
    expect(response.ok(), path).toBe(true);
    return (await response.json()) as { id: string; token: string };
  };
  // More than one page of entries.
  const source = await post('/sources', { name: 'Synthetic activity list', kind: 'manual' });
  for (let index = 0; index < 55; index++) await post('/signals', { sourceId: source.id, title: `Synthetic entry ${index}`, url: `https://news.example.test/activity/${index}` });

  await page.getByRole('link', { name: 'Open workspace activity' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();
  const entries = page.getByRole('list', { name: 'Activity' }).getByRole('listitem');
  await expect(entries).toHaveCount(50);
  await expect(entries.first()).toContainText('Signal added');
  await expect(entries.first()).toContainText('You');
  await check(page, 'activity');
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect.poll(() => entries.count()).toBeGreaterThan(55);

  await page.getByLabel('Event', { exact: true }).selectOption({ label: 'Source added' });
  await expect(entries.first()).toContainText('Source added');
  await expect(page.getByRole('list', { name: 'Activity' })).not.toContainText('Signal added');
  await page.getByLabel('From').fill('2999-01-01');
  await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(entries).toHaveCount(50);

  // A real member: the API leaves managers' events out, and the filter does not offer them.
  const invitation = await post('/invitations', { email: 'activity-member@example.test', role: 'member' });
  const context = await browser.newContext();
  const member = await context.newPage();
  member.on('pageerror', (error) => errors.push(error.message));
  await member.goto(`/invite#${invitation.token}`);
  await member.getByLabel('Your name').fill('Activity Member');
  await member.getByLabel('Choose a password').fill(PASSWORD);
  await member.getByRole('button', { name: 'Accept' }).click();
  await expect(member.getByRole('combobox', { name: 'Workspace' }).locator('option:checked')).toHaveText(/\(member\)$/);
  await member.getByRole('link', { name: 'Open workspace activity' }).click();
  const seen = member.getByRole('list', { name: 'Activity' });
  await expect(seen.getByRole('listitem').first()).toContainText('Signal added');
  for (let more = 0; more < 5; more++) {
    const button = member.getByRole('button', { name: 'Load more' });
    if (!(await button.isVisible())) break;
    const before = await seen.getByRole('listitem').count();
    await button.click();
    await expect.poll(() => seen.getByRole('listitem').count()).toBeGreaterThan(before);
  }
  for (const hidden of ['Invitation', 'Source added', 'Blocklist', 'Webhook', 'Contact erased', 'Retention']) await expect(seen).not.toContainText(hidden);
  await expect(member.getByLabel('Event', { exact: true }).getByRole('option', { name: /Invitation|Blocklist|Webhook|Source added/ })).toHaveCount(0);
  await check(member, 'activity-member');
  await context.close();

  // The states a real workspace cannot easily show are served as fixtures.
  await page.route('**/activity*', (route) => (route.request().resourceType() === 'fetch' ? route.fulfill({ json: { items: [], nextCursor: null } }) : route.continue()));
  await page.reload();
  await expect(page.getByText('No activity yet')).toBeVisible();
  await page.unroute('**/activity*');
  expect(errors).toEqual([]);
});
