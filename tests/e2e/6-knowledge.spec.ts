import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

async function bothThemes(page: Page, label: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${label} ${theme}`);
  }
  await setTheme(page, 'light');
}

test('company knowledge and ICPs are kept by hand, and suggestions add only what is chosen', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  test.setTimeout(150_000);
  await signInPatiently(page, OWNER);
  await page.goto('/dashboard');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Company knowledge' }).click();

  const website = page.getByRole('region', { name: 'Company website' });
  await expect(website.getByRole('button', { name: 'Analyse website' })).toBeDisabled();

  const knowledge = page.getByRole('region', { name: 'Company, offer and context' });
  await expect(knowledge.getByText('Nothing saved yet')).toBeVisible();
  await knowledge.getByLabel('Kind of entry').selectOption('offering');
  await knowledge.getByLabel('New entry text').fill('We make <b>pumps</b>');
  await knowledge.getByRole('button', { name: 'Add entry' }).click();
  // Stored text is shown as text.
  await expect(knowledge.getByText('We make <b>pumps</b>', { exact: true })).toBeVisible();
  await expect(knowledge.getByText(/^Entered by a person on /)).toBeVisible();
  await knowledge.getByRole('button', { name: /^Edit Offer/ }).click();
  await knowledge.getByLabel('Offer text').fill('We make pumps for water utilities');
  await knowledge.getByRole('button', { name: 'Save entry' }).click();
  await expect(knowledge.getByText('We make pumps for water utilities', { exact: true })).toBeVisible();

  // With no provider, a suggestion is refused and nothing changes; hand entry works.
  await page.getByRole('button', { name: 'New ICP' }).click();
  const editor = page.getByRole('group', { name: 'New ICP' });
  await editor.getByLabel('Name').fill('Utilities');
  // Text that is no country holds the form back, and everything typed stays.
  const countries = editor.getByLabel('Countries', { exact: true });
  await countries.fill('germanyy');
  await editor.getByRole('button', { name: 'Save ICP' }).click();
  expect(await countries.evaluate((input: HTMLInputElement) => input.validationMessage)).toContain('Choose a country');
  await expect(editor.getByLabel('Name')).toHaveValue('Utilities');
  // By keyboard: search by name, Enter chooses; in a tag field Enter adds and does not save.
  await countries.fill('germ');
  await countries.press('Enter');
  await expect(editor.getByRole('button', { name: 'Remove Germany' })).toBeVisible();
  const roles = editor.getByLabel('Roles and titles', { exact: true });
  await roles.fill('Sales, marketing');
  await roles.press('Enter');
  const remove = editor.getByRole('button', { name: 'Remove Sales, marketing' });
  await expect(remove).toBeVisible();
  await remove.press('Enter');
  await expect(remove).toHaveCount(0);
  await editor.getByText(/^Exclusions/).press('Enter');
  await editor.getByLabel('Excluded industries', { exact: true }).fill('Resellers');
  await editor.getByRole('button', { name: 'Save ICP' }).click();

  const icp = page.getByRole('region', { name: 'Utilities' });
  await expect(icp.getByText('Version 1', { exact: true })).toBeVisible();
  await expect(icp.getByText('Countries: DE')).toBeVisible();
  await expect(icp.getByText('Excluded industries: Resellers')).toBeVisible();
  await icp.getByRole('button', { name: 'Suggest changes to Utilities' }).click();
  // Refused for want of a provider, or because an earlier test left history off.
  await expect(icp.getByRole('alert')).toContainText(/AI (provider|history)/);

  await icp.getByRole('button', { name: 'Edit Utilities' }).click();
  await icp.getByRole('button', { name: 'Remove Germany' }).click();
  await icp.getByLabel('Countries', { exact: true }).fill('AT');
  await icp.getByRole('button', { name: 'Save ICP' }).click();
  await expect(icp.getByText('Version 2', { exact: true })).toBeVisible();
  await icp.getByRole('button', { name: 'Versions of Utilities' }).click();
  const history = icp.getByRole('list', { name: 'Version history of Utilities' });
  await expect(history.getByText('Added Countries: AT')).toBeVisible();
  await expect(history.getByText('Removed Countries: DE')).toBeVisible();

  await bothThemes(page, 'company knowledge');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'company knowledge at 375');
  await page.setViewportSize({ width: 1280, height: 800 });

  // The CI stack approves no endpoint, so a finished suggestion is served as a fixture.
  const real = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string }[] };
  const list = `/api/v1/workspaces/${real.workspaces[0]!.id}/icps`;
  const stored = ((await (await page.request.get(list)).json()) as { items: Array<Record<string, unknown>> }).items[0]!;
  const proposal = { id: '00000000-0000-4000-8000-000000000003', status: 'succeeded', error: null, add: { titles: ['Buyer'] }, exclusions: ['Public sector', 'Resellers abroad'], unusable: ['Europe'] };
  let waiting = true;
  let sent: unknown;
  await page.route('**/icps', (route) => route.fulfill({ json: { items: [{ ...stored, proposal: waiting ? proposal : null }] } }));
  await page.route('**/proposals/*/accept', (route) => {
    sent = route.request().postDataJSON();
    waiting = false;
    return route.fulfill({ status: 200, json: {} });
  });
  await page.reload();
  const form = icp.getByRole('form', { name: 'Suggested changes to Utilities' });
  await expect(form.getByRole('group', { name: 'Suggested exclusions: not added' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Accept selected' })).toBeDisabled();
  await form.getByRole('checkbox', { name: 'Roles and titles: Buyer' }).check();
  await form.getByLabel('Exclude "Public sector" as').selectOption('industries');
  await bothThemes(page, 'suggestion');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'suggestion at 375');
  await page.setViewportSize({ width: 1280, height: 800 });
  await form.getByRole('button', { name: 'Accept selected' }).click();
  const confirm = page.getByRole('dialog', { name: 'Some exclusions will not be added' });
  await expect(confirm).toContainText('Resellers abroad');
  expect(sent).toBeUndefined();
  await bothThemes(page, 'unadded exclusions dialog');
  await confirm.getByRole('button', { name: 'Accept without them' }).click();
  await expect(icp.getByText('Saved as a new version. Not added, because no field was chosen: Resellers abroad.')).toBeVisible();
  expect(sent).toEqual({ baseVersion: 2, changes: { titles: ['Buyer'], exclusions: { industries: ['Public sector'] } } });
  await expect(form).toHaveCount(0);
  await page.unroute('**/icps');

  await page.reload();
  await knowledge.getByRole('button', { name: /^Delete Offer/ }).click();
  await page.getByRole('dialog', { name: 'Delete entry?' }).getByRole('button', { name: 'Delete entry' }).click();
  await expect(knowledge.getByText('Nothing saved yet')).toBeVisible();
  expect(errors).toEqual([]);
});
