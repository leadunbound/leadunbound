import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { OWNER, PASSWORD, expectAccessible, expectNoPageScroll, screenshot, setTheme, signIn } from './helpers.js';

// One signed-in browser for the whole file keeps within the sign-in rate limit.
let context: BrowserContext;
let page: Page;
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, OWNER);
});
test.afterAll(async () => {
  expect(errors).toEqual([]);
  await context.close();
});

const themeAtDomReady = () => page.evaluate(() => (window as unknown as { themeAtReady: string }).themeAtReady);

test('theme follows the system, persists a choice and applies before paint', async () => {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { themeAtReady?: string }).themeAtReady = document.documentElement.dataset.theme;
    });
  });
  await setTheme(page, 'dark');
  await setTheme(page, 'light');

  await page.getByRole('button', { name: /^User menu/ }).click();
  await page.getByText('dark', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  expect(await themeAtDomReady()).toBe('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.getByRole('button', { name: /^User menu/ }).click();
  await expect(page.getByRole('radio', { name: 'dark' })).toBeChecked();
  await page.getByText('system', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^User menu/ })).toBeFocused();
});

test('sidebar collapses, persists and links every built module', async () => {
  await page.goto('/dashboard');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link')).toHaveCount(9);
  await expect(nav.getByText('Not available')).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('E2E Workspace');
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Overview');

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();
  await expectAccessible(page, 'collapsed sidebar');
  await screenshot(page, 'dashboard-collapsed-light');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
});

test('dashboard and settings pass accessibility rules in both themes', async () => {
  for (const [path, name] of [['/dashboard', 'dashboard'], ['/settings', 'settings']] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    if (path === '/settings') await expect(page.getByRole('table', { name: 'Workspace members' })).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expectAccessible(page, `${name} ${theme}`);
      await screenshot(page, `${name}-${theme}`);
    }
    await setTheme(page, 'light');
  }
});

test('error and loading states can recover', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/workspaces/*/members', async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Internal error' } } });
  });
  await page.goto('/settings');
  await expect(page.getByRole('status').filter({ hasText: 'Loading members' })).toBeVisible();
  await screenshot(page, 'state-loading-light');
  release();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load members' })).toBeVisible();
  await expectAccessible(page, 'error state');
  await screenshot(page, 'state-error-light');
  await page.unroute('**/api/v1/workspaces/*/members');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('table', { name: 'Workspace members' })).toBeVisible();
});

test('destructive actions use dialogs and keep existing rules', async () => {
  await page.goto('/settings');
  const open = page.getByRole('button', { name: 'Delete workspace…' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Delete workspace?' });
  await expect(dialog).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `dialog ${theme}`);
    // Viewport only: a modal backdrop does not extend over a full-page capture.
    await page.screenshot({ path: `test-results/screenshots/p01b/dialog-delete-${theme}.png`, animations: 'disabled' });
  }
  await setTheme(page, 'light');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();

  // The only owned workspace cannot be deleted.
  await open.click();
  await dialog.getByLabel(/to confirm/).fill('E2E Workspace');
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Schedule deletion' }).click();
  await expect(dialog.getByRole('alert')).toContainText('only workspace you own');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByLabel('New workspace name').fill('Second Workspace');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const selector = page.getByRole('combobox', { name: 'Workspace' });
  await expect(selector.getByRole('option')).toHaveCount(2);
  await selector.selectOption({ label: 'Second Workspace (owner)' });
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Second Workspace');
  await expect(page.getByRole('table', { name: 'Workspace members' }).getByRole('row')).toHaveCount(2);
  await open.click();
  await dialog.getByLabel(/to confirm/).fill('Second Workspace');
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Schedule deletion' }).click();
  const banner = page.getByRole('status').filter({ hasText: 'read only and will be deleted' });
  await expect(banner).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `deletion pending ${theme}`);
  }
  await setTheme(page, 'light');
  // SF-02C: the banner and the dialog at phone width.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(banner).toBeVisible();
  await expectNoPageScroll(page, 'deletion pending at 375');
  await page.setViewportSize(desktop);
  await page.getByRole('button', { name: 'Cancel deletion' }).click();
  await expect(banner).toHaveCount(0);
  await selector.selectOption({ label: 'E2E Workspace (owner)' });

  await page.getByRole('button', { name: 'Remove E2E Member' }).click();
  const remove = page.getByRole('dialog', { name: 'Remove member?' });
  await expect(remove.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await remove.getByRole('button', { name: 'Remove member' }).click();
  await expect(page.getByRole('table', { name: 'Workspace members' }).getByRole('row')).toHaveCount(2);
});

test('sidebar stays in view while a long page scrolls', async () => {
  await page.goto('/settings');
  await expect(page.getByRole('table', { name: 'Workspace members' })).toBeVisible();
  await page.mouse.wheel(0, 2000);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeInViewport();
});

test('layouts work at phone and tablet widths', async () => {
  for (const [width, height] of [[375, 812], [768, 1024]] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ['/dashboard', '/settings']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (path === '/settings') await expect(page.getByRole('table', { name: 'Workspace members' })).toBeVisible();
      await expectNoPageScroll(page, `${path} at ${width}`);
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/settings');
  // Every member action is on screen without sideways scrolling.
  const leave = page.getByRole('button', { name: 'Leave workspace…' });
  await leave.scrollIntoViewIfNeeded();
  await expect(leave).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/dashboard');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await screenshot(page, 'mobile-dashboard-light');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expectAccessible(page, 'mobile drawer');
  await page.screenshot({ path: 'test-results/screenshots/p01b/mobile-menu-light.png' });
  await page.getByRole('dialog').getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('dialog')).toBeHidden();
  await setTheme(page, 'dark');
  await expect(page.getByRole('table', { name: 'Workspace members' })).toBeVisible();
  await expectAccessible(page, 'mobile settings dark');
  await screenshot(page, 'mobile-settings-dark');
  await setTheme(page, 'light');
});

test('existing URLs still respond and public screens fit a phone', async ({ browser }) => {
  const anonymous = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const visitor = await anonymous.newPage();
  for (const path of ['/', '/setup', '/login', '/invite', '/dashboard', '/settings', '/healthz']) {
    expect((await visitor.goto(path))?.status(), path).toBe(200);
  }
  for (const path of ['/setup', '/login', '/invite']) {
    await visitor.goto(path);
    await expect(visitor.locator('body')).toBeVisible();
    await expectNoPageScroll(visitor, `${path} at 375`);
  }
  await visitor.goto('/login');
  await screenshot(visitor, 'mobile-login-light');
  await anonymous.close();
});

test('a form cannot be sent before the page is ready, and would not put its fields in the address', async ({ browser }) => {
  const scriptless = await browser.newContext({ javaScriptEnabled: false });
  const visitor = await scriptless.newPage();
  for (const [path, submit] of [['/login', 'Sign in'], ['/setup', undefined], ['/password-reset', 'Send reset link']] as const) {
    await visitor.goto(path);
    const button = visitor.locator('form button[type="submit"]');
    await expect(button, path).toBeDisabled();
    if (submit) await expect(button, path).toHaveText(submit);
    await expect(visitor.locator('form'), path).toHaveAttribute('method', 'post');
  }
  await scriptless.close();
});

test('a visitor sees the LeadUnbound landing page and favicon', async ({ browser }) => {
  const visitor = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const landing = await visitor.newPage();
  await landing.goto('/');
  await expect(landing).toHaveTitle('LeadUnbound');
  await expect(landing.getByRole('heading', { level: 1, name: 'Own your pipeline.' })).toBeVisible();
  await expect(landing.getByRole('img', { name: 'LeadUnbound' })).toBeVisible();
  await expect(landing.getByText('Your agents. Your AI. Your data.')).toBeVisible();
  await expect(landing.getByText('Open-source. Self-hosted. Human-approved.')).toBeVisible();
  await expect(landing.getByText('no hosted AI provider has been verified')).toBeVisible();
  for (const name of ['Sign in', 'Documentation', 'Self-host']) await expect(landing.getByRole('link', { name, exact: true })).toBeVisible();
  const icon = await landing.locator('link[rel="icon"]').getAttribute('href');
  expect((await landing.request.get(icon!)).headers()['content-type']).toContain('image/svg+xml');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(landing, theme);
    await expectAccessible(landing, `landing ${theme}`);
  }
  await expectNoPageScroll(landing, 'landing');
  await visitor.close();
});
