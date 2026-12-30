import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, expectAccessible, expectNoPageScroll, setTheme, signIn } from './helpers.js';

const OWNER = 'successor@example.test';

async function bothThemes(page: Page, label: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${label} ${theme}`);
  }
  await setTheme(page, 'light');
}

test('an owner adds, acknowledges, routes and retires a provider, and a member cannot reach any of it', async ({ page, browser }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, OWNER);
  await page.goto('/settings');
  await page.getByRole('link', { name: 'AI providers' }).click();

  const add = page.getByRole('region', { name: 'Add a provider' });
  await add.getByRole('radio', { name: 'Anthropic' }).check();
  await add.getByLabel('Name').fill('Screens provider');
  await add.getByRole('button', { name: 'Add provider' }).click();
  const card = page.getByRole('region', { name: 'Screens provider' });
  await expect(card.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(card.getByText('Not configured')).toBeVisible();
  await expect(card.getByText('Remote: outside your network (refused while local only is on)')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Test Screens provider' })).toBeDisabled();

  // The destination is acknowledged before anything can be tested; a vendor still cannot be enabled.
  await card.getByRole('button', { name: 'Acknowledge destination of Screens provider' }).click();
  await expect(card.getByRole('button', { name: 'Acknowledge destination of Screens provider' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Enable Screens provider' })).toBeDisabled();
  await expect(card.getByText('Real provider keys are not permitted yet, so this provider cannot be enabled.').first()).toBeVisible();

  const localOnly = page.getByRole('checkbox', { name: 'Use local providers only' });
  await expect(localOnly).toBeChecked();
  await localOnly.click();
  await expect(localOnly).not.toBeChecked();
  await expect(card.getByText('Remote: outside your network', { exact: true })).toBeVisible();
  await localOnly.click();
  await expect(localOnly).toBeChecked();

  const limits = page.getByRole('region', { name: 'Limits and retention' });
  await expect(limits.getByLabel('Tasks running at once')).toHaveValue('2');
  await limits.getByLabel('Tasks running at once').fill('3');
  await limits.getByRole('checkbox', { name: 'Keep no history' }).check();
  await limits.getByRole('button', { name: 'Save limits and retention' }).click();
  await expect(limits.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(limits.getByLabel('Tasks running at once')).toHaveValue('3');
  await expect(limits.getByRole('checkbox', { name: 'Keep no history' })).toBeChecked();

  // Shortening a retention period deletes data, so it asks first.
  await limits.getByLabel('Days to keep inputs').fill('1');
  await limits.getByRole('button', { name: 'Save limits and retention' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete older data?' });
  await confirmation.getByLabel('Type "delete" to confirm').fill('no');
  await confirmation.getByRole('button', { name: 'Save and delete' }).click();
  await expect(confirmation.getByRole('alert')).toHaveText('Type delete to confirm');
  await bothThemes(page, 'retention dialog');
  await confirmation.getByLabel('Type "delete" to confirm').fill('delete');
  await confirmation.getByRole('button', { name: 'Save and delete' }).click();
  await expect(limits.getByRole('status')).toHaveText('Saved.');
  await expect(limits.getByLabel('Days to keep inputs')).toHaveValue('1');

  const routing = page.getByRole('region', { name: 'Task routing' });
  const task = routing.getByRole('group', { name: 'Qualify lead' });
  await expect(task.getByText('No route: this task cannot run')).toBeVisible();
  const shared = routing.getByRole('group', { name: 'Workspace default' });
  await shared.getByLabel('Provider').selectOption({ label: 'Screens provider' });
  await shared.getByLabel('Model').fill('default-model');
  await shared.getByRole('button', { name: 'Save route for Workspace default' }).click();
  await expect(task.getByText('Uses the workspace default. Blocked: the provider is disabled')).toBeVisible();
  await task.getByLabel('Provider').selectOption({ label: 'Screens provider' });
  await task.getByLabel('Model').fill('synthetic-model');
  await task.getByRole('button', { name: 'Save route for Qualify lead' }).click();
  await expect(task.getByText('Blocked: the provider is disabled')).toBeVisible();

  await bothThemes(page, 'AI settings');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'AI settings at 375');
  await page.setViewportSize({ width: 1280, height: 800 });

  await card.getByRole('button', { name: 'Retire Screens provider' }).click();
  const dialog = page.getByRole('dialog', { name: 'Retire provider?' });
  await dialog.getByLabel('Type "Screens provider" to confirm').fill('wrong');
  await dialog.getByRole('button', { name: 'Retire provider' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The name does not match');
  await bothThemes(page, 'retire dialog');
  await dialog.getByLabel('Type "Screens provider" to confirm').fill('Screens provider');
  await dialog.getByRole('button', { name: 'Retire provider' }).click();
  await expect(card).toHaveCount(0);
  await expect(task.getByText('No route: this task cannot run')).toBeVisible();

  await page.goto('/settings');
  await page.getByLabel('Email', { exact: true }).fill('ai-member@example.test');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByTestId('invite-link').textContent();
  const context = await browser.newContext();
  const member = await context.newPage();
  await member.goto(link!);
  await member.getByLabel('Your name').fill('AI Member');
  await member.getByLabel('Choose a password').fill(PASSWORD);
  await member.getByRole('button', { name: 'Accept' }).click();
  await expect(member.getByRole('combobox', { name: 'Workspace' }).locator('option:checked')).toHaveText(/\(member\)$/);
  await member.getByRole('link', { name: 'Settings' }).click();
  await expect(member.getByRole('table', { name: 'Workspace members' })).toBeVisible();
  await expect(member.getByRole('link', { name: 'AI providers' })).toHaveCount(0);
  const requests: string[] = [];
  member.on('request', (request) => requests.push(request.url()));
  await member.goto('/settings/ai');
  await expect(member.getByText('Only owners and admins manage AI providers')).toBeVisible();
  expect(requests.filter((url) => /\/(providers|ai)(\/|$)/.test(new URL(url).pathname.replace(/^\/settings\/ai$/, '')))).toEqual([]);
  await context.close();
  expect(errors).toEqual([]);
});

// The CI stack approves no endpoint, so the states that need a working provider are served as fixtures.
test('testing shows progress and each result, with fixtures for the server', async ({ page }) => {
  const provider = {
    id: '00000000-0000-4000-8000-000000000001', kind: 'openai_compatible', displayName: 'Fixture local', endpointName: 'fixture',
    enabled: true, version: 0, destination: { location: 'local', acknowledged: true }, key: null, blockedBy: null,
    status: 'untested' as string, failure: null as string | null, lastTestAt: null as string | null, lastTestId: null as string | null, validatedLiveAt: null,
  };
  const taskId = '00000000-0000-4000-8000-000000000002';
  let outcome: { state: string; error: string | null } = { state: 'running', error: null };
  let cancelled = false;
  await signIn(page, OWNER);
  await page.route('**/providers', (route) =>
    route.fulfill({ json: { items: [provider], endpoints: [{ name: 'fixture', kind: 'openai_compatible', location: 'local' }], localOnly: true } }));
  await page.route('**/ai/routes', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/providers/*/test', (route) => route.fulfill({ status: 202, json: { id: taskId, state: 'queued' } }));
  await page.route(`**/ai/tasks/${taskId}`, (route) => route.fulfill({ json: { id: taskId, requestId: 'req-fixture', ...outcome } }));
  await page.route(`**/ai/tasks/${taskId}/cancel`, (route) => {
    cancelled = true;
    outcome = { state: 'cancelled', error: 'cancelled' };
    return route.fulfill({ status: 200, json: {} });
  });
  await page.goto('/settings/ai');
  const card = page.getByRole('region', { name: 'Fixture local' });
  await card.getByLabel('Model to test on Fixture local').fill('synthetic-model');
  const run = card.getByRole('button', { name: 'Test Fixture local' });

  await run.click();
  await expect(card.getByText('Testing. You can leave this page.')).toBeVisible();
  await expect(run).toBeDisabled();
  await card.getByRole('button', { name: 'Cancel test of Fixture local' }).click();
  await expect(card.getByText('Test cancelled.')).toBeVisible();
  expect(cancelled).toBe(true);

  Object.assign(provider, { status: 'failed', failure: 'auth_failed', lastTestAt: new Date().toISOString(), lastTestId: taskId });
  outcome = { state: 'failed', error: 'auth_failed' };
  await run.click();
  await expect(card.getByText('Test failed: authentication.')).toBeVisible();
  await expect(card.getByText('Failed: authentication', { exact: true })).toBeVisible();
  await expect(card.getByText(`Task ${taskId}, provider request req-fixture`)).toBeVisible();
  await expect(card.getByLabel('Model to test on Fixture local')).toHaveValue('synthetic-model');

  Object.assign(provider, { status: 'connected', failure: null });
  outcome = { state: 'succeeded', error: null };
  await run.click();
  await expect(card.getByText('Test succeeded.')).toBeVisible();
  await expect(card.getByText('Connected', { exact: true })).toBeVisible();
  await bothThemes(page, 'connected provider');

  await page.unroute('**/providers');
  await page.route('**/providers', (route) => route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Internal error' } } }));
  await page.reload();
  await expect(page.getByText('Could not load AI settings: Internal error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});
