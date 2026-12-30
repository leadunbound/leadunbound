import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

async function check(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${name} ${theme}`);
  }
  await setTheme(page, 'light');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, `${name} at 375`);
  await page.setViewportSize({ width: 1280, height: 800 });
}

// Follows the earlier files, which leave synthetic contacts and a manual source.
test('a policy and a permission make one contact eligible; leads are reviewed; a list is kept', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);
  const origin = new URL(page.url()).origin;
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string }[] };
  const base = `/api/v1/workspaces/${me.workspaces[0]!.id}`;
  const sources = (await (await page.request.get(`${base}/sources`)).json()) as { items: { id: string; name: string }[] };
  const sourceId = sources.items.find((source) => source.name === 'Synthetic contact list')!.id;
  const made = await page.request.post(`${base}/contacts`, {
    headers: { origin },
    data: { sourceId, basis: 'legitimate_interests', email: 'review@example.test', firstName: 'Rita', lastName: 'Review', country: 'DE' },
  });
  expect(made.status()).toBe(201);
  const contactId = ((await made.json()) as { id: string }).id;

  await page.goto(`/leads/${contactId}`);
  await expect(page.getByText('There is no policy for this country.')).toBeVisible();

  await page.goto('/settings/privacy');
  await page.getByText('Add a policy version').click();
  await page.getByLabel('Country code').fill('DE');
  await page.getByRole('checkbox', { name: 'legitimate interests' }).check();
  await page.getByLabel('Legal reviewer').fill('Synthetic Reviewer');
  await page.getByLabel('Review date').fill('2026-12-01');
  await page.getByRole('button', { name: 'Save policy' }).click();
  await expect(page.getByRole('list', { name: 'Eligibility policies' })).toContainText('DE, version 1');
  await check(page, 'policies');

  await page.goto(`/leads/${contactId}`);
  await page.getByText('Record permission to email').click();
  await page.getByLabel('Basis').selectOption('legitimate_interests');
  await page.getByRole('button', { name: 'Record permission' }).click();
  await expect(page.getByText('Eligible under the recorded permission.')).toBeVisible();
  await check(page, 'permission');
  await page.getByRole('button', { name: 'Record withdrawal' }).click();
  await expect(page.getByText('Not eligible: no permission to contact.')).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Review queue' }).click();
  const rita = page.getByRole('region', { name: 'Rita Review' });
  await expect(rita.getByRole('button', { name: 'Reject' })).toBeDisabled();
  // Regression: the weights are percentage points and were shown a hundredfold.
  for (const weight of ['weight 45%.', 'weight 30%.', 'weight 15%.', 'weight 10%.']) {
    await expect(rita.getByRole('list', { name: 'Score components' })).toContainText(weight);
  }
  await check(page, 'review');
  await rita.getByLabel('Reason to reject').selectOption('role');
  await rita.getByRole('button', { name: 'Reject' }).click();
  await expect(rita).toHaveCount(0);
  await page.goto(`/leads/${contactId}`);
  await expect(page.getByText(/^Rejected: role on /)).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Approved on /)).toBeVisible();

  // The score and its parts, and the qualification card (no provider is asked here).
  await page.goto(`/leads/${contactId}`);
  const score = page.getByRole('region', { name: 'Score' });
  await expect(score.getByRole('list', { name: 'Score components' })).toContainText('data quality');
  await expect(score).toContainText('of 100');
  await expect(page.getByRole('region', { name: 'AI qualification' })).toContainText('No name or email address is sent');
  await check(page, 'contact with score');

  const companies = (await (await page.request.get(`${base}/companies?limit=1`)).json()) as { items: { id: string }[] };
  await page.goto(`/leads/companies/${companies.items[0]!.id}`);
  const facts = page.getByRole('region', { name: 'Company facts' });
  await facts.getByLabel('Value').fill('Synthetic pumps');
  await facts.getByLabel('Page it came from').fill('https://example.test/about');
  await facts.getByRole('button', { name: 'Record fact' }).click();
  await expect(facts).toContainText('Synthetic pumps, recorded');
  await expect(facts).toContainText('Reading company websites is off on this server.');
  await check(page, 'company facts');

  await page.goto('/settings/ai');
  const runners = page.getByRole('region', { name: 'Local CLI runners' });
  await runners.getByRole('button', { name: 'Make a pairing code' }).click();
  const code = (await runners.locator('code').textContent())!;
  const paired = await page.request.post('/api/v1/runners/pair', {
    headers: { 'osp-runner-protocol': '1' },
    data: { code, name: 'Synthetic bench', adapters: [{ adapterId: 'custom', cliVersion: 'fake-1', imageDigest: `sha256:${'a'.repeat(64)}`, capabilities: { structuredOutput: true, toolFree: true, reportsUsage: true, cancellation: true, dataDestination: 'remote', authentication: 'none' } }] },
  });
  expect(paired.status()).toBe(200);
  await page.reload();
  await expect(runners).toContainText('Synthetic bench: offline');
  await runners.getByLabel('Gate evidence').fill('Synthetic browser test, no CLI');
  await runners.getByRole('button', { name: 'Enable' }).click();
  await expect(runners).toContainText(': enabled');
  await check(page, 'runners');
  await runners.getByRole('button', { name: 'Revoke Synthetic bench' }).click();
  await expect(runners).toContainText('Synthetic bench: revoked');

  await page.goto('/lists');
  await page.getByLabel('Name').fill('Reviewed');
  await page.getByRole('button', { name: 'Create list' }).click();
  const list = page.getByRole('region', { name: 'Reviewed' });
  await list.getByRole('button', { name: 'Show contacts' }).click();
  await expect(list.getByText('This list is empty.')).toBeVisible();
  await check(page, 'lists');
  expect(errors).toEqual([]);
});
