import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signIn } from './helpers.js';

// The successor of the ownership scenario is the remaining Owner.
const OWNER = 'successor@example.test';
const KEY = 'synthetic-'.padEnd(40, 'x');

test('a provider key is write-only: entered, replaced and revoked without ever being shown', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, OWNER);
  const me = await (await page.request.get('/api/v1/me')).json();
  const workspaceId = me.workspaces[0].id as string;
  const created = await page.request.post(`/api/v1/workspaces/${workspaceId}/providers`, {
    headers: { origin: new URL(baseURL!).origin, 'idempotency-key': crypto.randomUUID() },
    data: { kind: 'openai', displayName: 'E2E provider' },
  });
  expect(created.status()).toBe(201);

  const bodies: string[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/providers')) void response.text().then((text) => bodies.push(text), () => {});
  });
  await page.goto('/settings/ai');
  const field = page.getByLabel('API key for E2E provider');
  await expect(field).toHaveAttribute('type', 'password');
  await field.fill(KEY);
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText(`A key ending ${KEY.slice(-4)} was set`)).toBeVisible();
  await expect(field).toHaveValue('');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Replace key' })).toBeVisible();
  await expect(field).toHaveValue('');
  expect(await page.content()).not.toContain(KEY);

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `provider key ${theme}`);
  }
  await setTheme(page, 'light');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'provider key at 375');

  await page.getByRole('button', { name: 'Revoke key of E2E provider' }).click();
  await expect(page.getByText('No key is stored.')).toBeVisible();
  expect(bodies.join('')).not.toContain(KEY);
  expect(errors).toEqual([]);
});

test('settings drop offers they can no longer confirm after a failed refresh (R-14)', async ({ page }) => {
  await signIn(page, OWNER);
  await page.route('**/ownership-offers', (route) =>
    route.fulfill({ json: { items: [{ id: 'stale', userId: 'someone', name: 'Stale Person', offeredBy: 'Nobody', expiresAt: new Date().toISOString() }] } }));
  await page.route('**/ownership-offers/stale', (route) => route.fulfill({ status: 204 }));
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Withdraw offer to Stale Person' })).toBeVisible();
  await page.route('**/members', (route) => route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Internal error' } } }));
  await page.getByRole('button', { name: 'Withdraw offer to Stale Person' }).click();
  await expect(page.getByRole('button', { name: 'Withdraw offer to Stale Person' })).toHaveCount(0);
});
