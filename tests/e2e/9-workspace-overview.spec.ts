import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

async function capture(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `test-results/screenshots/pg20/${name}.png`, fullPage: true, animations: 'disabled' });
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

// Runs last. A new workspace shows the empty state; every record made here is synthetic.
test('the checklist and the overview show only what the workspace holds', async ({ page }) => {
  test.setTimeout(360_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);
  // Writes are limited to 20 a minute for each client, and the earlier files have used some: wait out the minute.
  await page.waitForTimeout(61_000);

  // The workspace of the earlier files: figures with denominators, each linked to its records.
  const figures = page.getByRole('list', { name: 'Figures' });
  await expect(figures.getByRole('link', { name: /\d+ of \d+ Agents running/ })).toHaveAttribute('href', '/agents');
  await expect(figures.getByRole('link', { name: /\d+ of \d+ Sources ready/ })).toHaveAttribute('href', '/settings/integrations');
  await expect(page.getByRole('list', { name: 'Recent signals' }).getByRole('listitem').first()).toBeVisible();
  // Regression: the overview said reviews and replies did not exist. It points at both.
  await expect(page.getByText('Reviews and replies are not available yet.')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open the review queue' })).toHaveAttribute('href', '/review');
  await expect(page.getByRole('link', { name: 'Open the inbox' })).toHaveAttribute('href', '/inbox');
  // What waits for a person is counted from the queue and the inbox, and each count opens its screen.
  const waiting = page.getByRole('list', { name: 'Waiting for you' });
  await expect(waiting.getByRole('link', { name: /\d+ Leads to review/ })).toHaveAttribute('href', '/review');
  await expect(waiting.getByRole('link', { name: /\d+ Replies waiting for a decision/ })).toHaveAttribute('href', '/inbox');
  await check(page, 'overview');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('New workspace name').fill('Empty Workspace');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const selector = page.getByRole('combobox', { name: 'Workspace' });
  await expect(selector.getByRole('option', { name: 'Empty Workspace (owner)' })).toBeAttached();
  await selector.selectOption({ label: 'Empty Workspace (owner)' });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Overview' }).click();

  // Nothing exists yet, so nothing is counted.
  await expect(page.getByText('Nothing is failed or blocked')).toBeVisible();
  await expect(page.getByText('No agents yet')).toBeVisible();
  await expect(page.getByText('No signals yet')).toBeVisible();
  await expect(page.getByText('Nothing to count yet')).toBeVisible();
  await expect(figures).toHaveCount(0);
  await expect(page.getByText(/Next: Company knowledge\./)).toBeVisible();
  await check(page, 'overview-empty');

  await page.getByRole('link', { name: 'Open the setup checklist' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Onboarding' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Step 1 of 5: Company knowledge' })).toBeVisible();
  const steps = page.getByRole('list', { name: 'Setup steps' }).getByRole('listitem');
  await expect(steps).toHaveCount(5);
  await expect(steps.filter({ hasText: 'Done' })).toHaveCount(0);
  await expect(steps.nth(1)).toContainText('Optional');
  // A required step is not passed by accident, and can be set aside and come back to.
  await expect(page.getByRole('button', { name: 'Next: AI provider' })).toBeDisabled();
  await check(page, 'onboarding');
  // Two paths to the same entries. What is typed in one survives the other, and a visit to the provider step.
  await page.getByLabel('New entry text').fill('Unsaved synthetic offer');
  await page.getByRole('radio', { name: 'From your website' }).check();
  await page.getByLabel('Website address').fill('https://example.test');
  await expect(page.getByLabel('New entry text')).toBeHidden();
  await page.getByRole('link', { name: 'Set up an AI provider' }).click();
  await expect(page.getByRole('heading', { name: 'Step 2 of 5: AI provider' })).toBeVisible();
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Website address')).toHaveValue('https://example.test');
  await page.getByRole('radio', { name: 'Type it yourself' }).check();
  await expect(page.getByLabel('New entry text')).toHaveValue('Unsaved synthetic offer');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: 'Step 2 of 5: AI provider' })).toBeVisible();
  await expect(page.getByText('No provider has passed its test. The other steps work without one.')).toBeVisible();
  await expect(steps.nth(0)).toContainText('Skipped');
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Step 1 of 5: Company knowledge' })).toBeVisible();

  // Coming back resumes at the first step neither done nor skipped.
  await page.goto('/onboarding');
  await expect(page).toHaveURL(/step=provider$/);
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('button', { name: 'New ICP' })).toBeVisible();
  // A skipped optional step is named as skipped, and does not count against the required ones.
  await expect(page.getByText('0 of 3 required steps done', { exact: true })).toBeVisible();
  await expect(page.getByText('0 of 2 optional steps done, 1 skipped.')).toBeVisible();
  // The sticky buttons hide nothing: suggestions under a field, or a box reached from the keyboard.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('button', { name: 'New ICP' }).click();
  const footerTop = () => page.locator('[data-wizard-footer]').evaluate((element) => element.getBoundingClientRect().top);
  const countries = page.getByLabel('Countries', { exact: true });
  await countries.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().bottom - (document.querySelector('[data-wizard-footer]')!.getBoundingClientRect().top - 2)));
  const at = (await countries.boundingBox())!;
  await page.mouse.click(at.x + 10, at.y + at.height / 2);
  await page.keyboard.type('aus');
  const suggestion = page.getByRole('button', { name: 'Austria (AT)' });
  await expect.poll(async () => (await suggestion.evaluate((element) => element.getBoundingClientRect().bottom)) - (await footerTop())).toBeLessThanOrEqual(2);
  await countries.fill('');
  await page.getByRole('checkbox', { name: '1-10' }).first().focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press(i < 6 ? 'Tab' : 'Shift+Tab');
  const box = page.locator('label:has(input:focus)');
  await expect.poll(async () => (await box.evaluate((element) => element.getBoundingClientRect().bottom)) - (await footerTop())).toBeLessThanOrEqual(0);
  await expect.poll(() => box.evaluate((element) => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  // A half-written profile is still there after leaving the step.
  await page.getByRole('button', { name: 'New ICP' }).click();
  await page.getByRole('group', { name: 'New ICP' }).getByLabel('Name').fill('Half written');
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Back', exact: true }).waitFor({ state: 'visible' });
  await page.goto('/onboarding?step=icp');
  await expect(page.getByRole('group', { name: 'New ICP' }).getByLabel('Name')).toHaveValue('Half written');
  await page.getByRole('group', { name: 'New ICP' }).getByRole('button', { name: 'Cancel' }).click();

  // The other steps are done with no provider, and each is marked only when its record exists.
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string; name: string }[] };
  const base = `/api/v1/workspaces/${me.workspaces.find((workspace) => workspace.name === 'Empty Workspace')!.id}`;
  const headers = { origin: new URL(page.url()).origin };
  const send = async (method: 'post' | 'patch', path: string, data: unknown) => {
    const response = await page.request[method](`${base}${path}`, { data, headers });
    expect(response.ok(), path).toBe(true);
    return (await response.json()) as { id: string };
  };
  await send('patch', '/business-profile', { add: [{ kind: 'context', content: 'Synthetic pump maker' }] });
  await page.goto('/onboarding?step=knowledge');
  await expect(steps.filter({ hasText: 'Done' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Next: AI provider' })).toBeVisible();
  await send('post', '/icps', { name: 'Synthetic buyers', criteria: { countries: ['DE'] } });
  await send('post', '/agents', { name: 'Synthetic draft agent' });
  await page.goto('/onboarding?step=agent');
  await expect(steps.filter({ hasText: 'Done' })).toHaveCount(3);
  await expect(page.getByRole('status').filter({ hasText: 'of which 1 still a draft' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).count().then((count) => expect(count).toBe(0));
  await page.getByRole('link', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: 'You are ready to go' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute('href', '/dashboard');
  await check(page, 'onboarding-finished');
  await page.goto('/onboarding?step=agent');
  await page.getByRole('link', { name: 'Continue your draft agent' }).click();
  await expect(page).toHaveURL(/\/agents\/new\?agent=[0-9a-f-]+&step=1&from=onboarding$/);
  // Leaving the agent wizard returns to the guided set-up.
  await page.getByRole('link', { name: 'Save and finish later' }).click();
  await expect(page).toHaveURL(/\/onboarding\?step=agent$/);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByText('The required setup steps are done.')).toBeVisible();
  await expect(figures.getByRole('link', { name: '0 of 1 Agents running' })).toBeVisible();
  await expect(figures.getByRole('listitem')).toHaveCount(1);

  // A member is offered no checklist. The role is changed in the browser only.
  await page.route('**/api/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { workspaces: { role: string }[] };
    for (const workspace of body.workspaces) workspace.role = 'member';
    await route.fulfill({ response, json: body });
  });
  await page.goto('/onboarding');
  await expect(page.getByText('Only an owner or admin can set up the workspace')).toBeVisible();
  await page.goto('/dashboard');
  await expect(page.getByRole('list', { name: 'Figures' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the setup checklist' })).toHaveCount(0);
  await page.unroute('**/api/v1/me');
  // Unsaved text belongs to one workspace, and ends with the sign-in. The page is loaded again with the real role.
  await page.goto('/onboarding?step=knowledge');
  await selector.selectOption({ label: 'Empty Workspace (owner)' });
  await page.getByLabel('New entry text').fill('Unsaved text of one workspace');
  await selector.selectOption({ index: 0 });
  await expect(page.getByLabel('New entry text')).toHaveValue('');
  await selector.selectOption({ label: 'Empty Workspace (owner)' });
  await expect(page.getByLabel('New entry text')).toHaveValue('Unsaved text of one workspace');
  const drafts = () => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('draft.')));
  expect(await drafts()).not.toEqual([]);
  // Another person's leftover is removed when the app opens.
  await page.evaluate(() => sessionStorage.setItem('draft.0.someone-else.workspace.entry', '"left behind"'));
  await page.reload();
  await expect(page.getByLabel('New entry text')).toHaveValue('Unsaved text of one workspace');
  expect((await drafts()).filter((key) => key.includes('someone-else'))).toEqual([]);
  await page.getByRole('button', { name: /^User menu/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await drafts()).toEqual([]);
  await signInPatiently(page, OWNER);
  await page.goto('/onboarding?step=knowledge');
  await expect(page.getByLabel('New entry text')).toHaveValue('');
  expect(errors).toEqual([]);
});
