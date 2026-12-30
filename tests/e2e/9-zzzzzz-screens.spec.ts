/**
 * DEMO P07: every screen, not only the main ones. Automated WCAG A and AA rules in both themes and no page scroll at
 * phone width; what each screen says when the API fails; and the same rules on an empty workspace. A manual audit is
 * still needed: these rules find only part of the problems.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const PUBLIC = ['/', '/docs', '/self-host', '/privacy', '/login', '/password-reset'];
const SCREENS = [
  '/dashboard', '/activity', '/agents', '/agents/new', '/signals', '/leads', '/leads/companies', '/leads/import', '/lists', '/review',
  '/inbox', '/campaigns', '/analytics', '/knowledge', '/onboarding', '/settings', '/settings/ai', '/settings/integrations',
  '/settings/senders', '/settings/audit', '/settings/privacy',
];

/** Waits until nothing on the page is still loading. */
const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('main [role="status"] .animate-pulse')).toHaveCount(0);
};

async function check(page: Page, path: string) {
  await page.goto(path);
  await settled(page);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${path} ${theme}`);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, path);
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('DEMO public pages are readable without an account', async ({ page }) => {
  test.setTimeout(240_000);
  for (const path of PUBLIC) await check(page, path);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Sign in to this installation' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('navigation', { name: 'About this software' }).getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
});

test('DEMO every screen meets the automated rules, with records and with none', async ({ page }) => {
  test.setTimeout(900_000);
  await signInPatiently(page, 'successor@example.test');
  const origin = new URL(page.url()).origin;
  const me = await (await page.request.get('/api/v1/me')).json();
  const base = `/api/v1/workspaces/${me.workspaces[0].id}`;
  const first = async (path: string) => (await (await page.request.get(base + path)).json()).items[0]?.id as string | undefined;
  const [agent, contact, company, campaign, conversation] = await Promise.all(['/agents', '/contacts', '/companies', '/campaigns', '/inbox'].map(first));
  const details = [
    ...['overview', 'leads', 'sources', 'campaign', 'activity', 'settings'].map((tab) => `/agents/${agent}/${tab}`),
    ...(contact ? [`/leads/${contact}`] : []),
    ...(company ? [`/leads/companies/${company}`] : []),
    ...(campaign ? [`/campaigns/${campaign}`] : []),
    ...(conversation ? [`/inbox/${conversation}`] : []),
  ];
  for (const path of [...SCREENS, ...details]) await check(page, path);

  // A workspace with nothing in it: every screen says so, rather than showing an empty area.
  const made = await page.request.post('/api/v1/workspaces', { headers: { origin }, data: { name: 'DEMO empty' } });
  expect(made.status()).toBe(201);
  const empty = (await made.json()).id as string;
  await page.goto('/dashboard');
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption(empty);
  await settled(page);
  for (const path of SCREENS) {
    // Client-side navigation keeps the chosen workspace.
    await page.goto(path);
    await settled(page);
    await expectAccessible(page, `empty ${path}`);
    await expect(page.locator('main')).not.toBeEmpty();
  }
});

test('DEMO every screen says so when its records cannot be read', async ({ page }) => {
  test.setTimeout(600_000);
  await signInPatiently(page, 'successor@example.test');
  await page.route('**/api/v1/workspaces/**', (route) => route.request().method() === 'GET'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal_error', message: 'Something went wrong' } }) })
    : route.continue());
  const silent: string[] = [];
  // Settings pages that are forms only have nothing to read.
  for (const path of SCREENS.filter((one) => one !== '/leads/import')) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const said = await page.getByRole('alert').filter({ hasText: /\S/ }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    const loading = await page.locator('main [role="status"] .animate-pulse').count();
    if (!said || loading) silent.push(`${path}${loading ? ' (still loading)' : ''}`);
    else await expectAccessible(page, `failed ${path}`);
  }
  expect(silent).toEqual([]);
});
