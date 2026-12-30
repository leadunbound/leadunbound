import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

/** A full-page capture draws the sticky sidebar at the scroll position, so each one is taken from the top. */
async function capture(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `test-results/screenshots/pg18/${name}.png`, fullPage: true, animations: 'disabled' });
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

// Follows 8-agents, which leaves two synthetic contacts and their company.
test('contacts and companies are shown with their records, imported after a dry run, blocked and erased', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Leads' }).click();
  const table = page.getByRole('table', { name: 'Contacts' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(table.getByText('Unknown: no permission to contact')).toHaveCount(2);
  await expect(table.getByRole('cell', { name: 'Synthetic filter tender' })).toHaveCount(2);

  // Without a manual source the import screen says where to add one (the list is stood in for).
  await page.route('**/api/v1/workspaces/*/sources', (route) => route.fulfill({ json: { items: [] } }));
  await page.getByRole('link', { name: 'Import CSV' }).click();
  await expect(page.getByText('Owners and admins add sources under Settings, Integrations.')).toBeVisible();
  await page.unroute('**/api/v1/workspaces/*/sources');
  await page.getByRole('link', { name: 'Back to contacts' }).click();

  // Import: a dry run first, which saves nothing.
  await page.getByRole('link', { name: 'Import CSV' }).click();
  const file = 'email,First name,Job title,Company name,Company website domain\nimported@example.test,<b>Mark</b>,Buyer,Synthetic Imports,imports.example.test\nnot-an-address,,,,\n';
  await page.getByLabel('CSV file').setInputFiles({ name: 'contacts.csv', mimeType: 'text/csv', buffer: Buffer.from(file) });
  await expect(page.getByLabel('Legal basis')).toHaveValue('');
  await page.getByLabel('Source').selectOption({ label: 'Synthetic contact list' });
  await page.getByLabel('Legal basis').selectOption('legitimate_interests');
  await page.getByLabel('Company name').selectOption('Company name');
  await page.getByLabel('Company website domain').selectOption('Company website domain');
  await page.getByRole('button', { name: 'Dry run' }).click();
  await expect(page.getByText('2 rows: 1 to add, 0 already there, 0 blocked, 1 rejected.')).toBeVisible();
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string }[] };
  const count = async () => ((await (await page.request.get(`/api/v1/workspaces/${me.workspaces[0]!.id}/contacts`)).json()) as { items: unknown[] }).items.length;
  expect(await count()).toBe(2);
  await check(page, 'import');
  await page.getByRole('button', { name: 'Confirm import' }).click();
  await expect(page.getByText('Imported: 1 added')).toBeVisible();
  expect(await count()).toBe(3);

  await page.getByRole('link', { name: 'Back to contacts' }).click();
  await expect(rows).toHaveCount(3);
  await expect(table.getByRole('link', { name: '<b>Mark</b>' })).toBeVisible();
  await page.getByLabel('Search', { exact: true }).fill('grace');
  await expect(rows).toHaveCount(1);
  await page.getByLabel('Search', { exact: true }).fill('');
  await page.getByText('Columns', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Score' }).uncheck();
  await expect(table.getByRole('columnheader', { name: 'Score' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Score' }).check();
  await check(page, 'contacts');

  // A list from the selection; no action grants eligibility.
  await page.getByRole('checkbox', { name: 'Select Ada Synthetic' }).check();
  const selection = page.getByRole('region', { name: 'Selected contacts' });
  await expect(selection.getByRole('button')).toHaveText(['Add to blocklist', 'Create list and add']);
  await selection.getByLabel('New list name').fill('Synthetic list');
  await selection.getByRole('button', { name: 'Create list and add' }).click();
  await expect(page.getByText('Added 1 to the list.')).toBeVisible();
  await page.getByLabel('List', { exact: true }).selectOption({ label: 'Synthetic list (1)' });
  await expect(rows).toHaveCount(1);
  await page.getByLabel('List', { exact: true }).selectOption('');
  await expect(rows).toHaveCount(3);

  await page.getByRole('checkbox', { name: 'Select <b>Mark</b>' }).check();
  await selection.getByRole('button', { name: 'Add to blocklist' }).click();
  await page.getByRole('dialog', { name: 'Add to the blocklist?' }).getByRole('button', { name: 'Add to blocklist' }).click();
  await expect(page.getByText('Added 1 address to the blocklist.')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export all contacts (CSV)' }).click();
  const exported = await readFile(await (await download).path(), 'utf8');
  expect(exported.split('\r\n').find((line) => line.includes('imported@example.test'))).toContain('"suppressed"');

  // One contact: provenance, evidence, processing record, and erasure with a typed confirmation.
  await page.getByRole('link', { name: '<b>Mark</b>' }).click();
  await expect(page.getByRole('list', { name: 'Processing records' })).toContainText('imported from Synthetic contact list, legal basis legitimate interests');
  await expect(page.getByText('No permission recorded.')).toBeVisible();
  await expect(page.getByText('No signals recorded for this company.')).toBeVisible();
  await check(page, 'contact');
  await page.getByRole('button', { name: 'Erase and keep blocked…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Erase contact?' });
  await dialog.getByLabel('Type delete to confirm').fill('no');
  await dialog.getByRole('button', { name: 'Erase permanently' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Type delete to confirm');
  await dialog.getByLabel('Type delete to confirm').fill('delete');
  await dialog.getByRole('button', { name: 'Erase permanently' }).click();
  await expect(page).toHaveURL(/\/leads$/);
  await expect(rows).toHaveCount(2);

  await page.getByRole('navigation', { name: 'Lead sections' }).getByRole('link', { name: 'Companies' }).click();
  await page.getByLabel('Search company names').fill('Synthetic Filters');
  await expect(page.getByRole('table', { name: 'Companies' }).locator('tbody tr')).toHaveCount(1);
  await check(page, 'companies');
  await page.getByRole('link', { name: 'Synthetic Filters' }).click();
  await expect(page.getByRole('list', { name: 'Signals' }).getByRole('link', { name: 'Synthetic filter tender' })).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByRole('list', { name: 'Provenance' })).toBeVisible();
  await check(page, 'company');

  // A member sees no import, export, delete or erase. The role is changed in the browser only.
  await page.route('**/api/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { workspaces: { role: string }[] };
    for (const workspace of body.workspaces) workspace.role = 'member';
    await route.fulfill({ response, json: body });
  });
  await page.goto('/leads');
  await expect(page.getByText('Only an owner or admin can import or export contacts.')).toBeVisible();
  await page.getByRole('link', { name: 'Ada Synthetic' }).click();
  await expect(page.getByText('Only an owner or admin can delete or erase a contact.')).toBeVisible();
  await page.goto('/leads/import');
  await expect(page.getByText('Only an owner or admin can import contacts')).toBeVisible();
  await page.unroute('**/api/v1/me');
  expect(errors).toEqual([]);
});
