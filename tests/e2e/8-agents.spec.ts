import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

const OWNER = 'successor@example.test';

/** A full-page capture draws the sticky sidebar at the scroll position, so each one is taken from the top. */
async function capture(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `test-results/screenshots/pg17/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function check(page: Page, label: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${label} ${theme}`);
    await capture(page, `${label.replaceAll(' ', '-')}-${theme}`);
  }
  await setTheme(page, 'light');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, `${label} at 375`);
  await capture(page, `${label.replaceAll(' ', '-')}-phone`);
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('a draft agent is set up step by step, sampled and corrected, and nothing is sent', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);

  // A workspace without sources says where to add one (the list is stood in for, as earlier files add some).
  await page.route('**/api/v1/workspaces/*/sources', (route) => route.fulfill({ json: { items: [] } }));
  await page.goto('/agents/new');
  await expect(page.getByText(/Owners and admins add sources in the/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'integration settings' })).toHaveAttribute('href', '/settings/integrations');
  await page.unroute('**/api/v1/workspaces/*/sources');

  // Synthetic sources and contacts, through the API: there is no screen for either yet.
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string }[] };
  const base = `/api/v1/workspaces/${me.workspaces[0]!.id}`;
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${base}${path}`, { data, headers });
    expect(response.status(), path).toBe(201);
    return (await response.json()) as { id: string };
  };
  const source = await post('/sources', { name: 'Synthetic contact list', kind: 'manual' });
  await post('/sources', { name: 'Synthetic tenders', kind: 'ted' });
  const signal = await post('/signals', { sourceId: source.id, title: 'Synthetic filter tender', url: 'https://news.example.test/filter', eventDate: new Date().toISOString().slice(0, 10) });
  const converted = await page.request.post(`${base}/signals/${signal.id}/convert`, { data: { name: 'Synthetic Filters', country: 'DE' }, headers });
  expect(converted.ok()).toBeTruthy();
  const companies = (await (await page.request.get(`${base}/companies`)).json()) as { items: { id: string; name: string }[] };
  const companyId = companies.items.find((company) => company.name === 'Synthetic Filters')!.id;
  for (const [firstName, jobTitle] of [['Ada', 'Intern'], ['Grace', 'Head of Operations']]) {
    await post('/contacts', { sourceId: source.id, basis: 'legitimate_interests', firstName, lastName: 'Synthetic', jobTitle, companyId });
  }

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Agents' }).click();
  await expect(page.getByText('No agents yet')).toBeVisible();
  await page.getByRole('link', { name: 'New agent' }).click();

  const steps = page.getByRole('list', { name: 'Setup steps' });
  await expect(steps.getByText('4. Communication: not available')).toBeVisible();
  await expect(page.getByText('Needs a name.')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Filter buyers');
  await page.getByLabel('Objective (optional)').fill('Find synthetic utilities buying filters');
  await expect(page.getByText(/Setup: An owner or admin has not recorded a review/)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Synthetic contact list' }).check();
  await check(page, 'wizard sources');
  await page.getByRole('button', { name: 'Save and continue' }).click();

  await expect(page.getByRole('heading', { name: 'Audience: Filter buyers' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to sample' })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Audience: Filter buyers' })).toBeVisible();
  await page.getByRole('button', { name: 'New ICP' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Filter operations');
  await page.getByLabel('Countries', { exact: true }).fill('DE');
  await page.getByRole('button', { name: 'Save ICP' }).click();
  await expect(page.getByLabel('ICP for this agent').locator('option:checked')).toHaveText('Filter operations');
  await check(page, 'wizard audience');
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Filter buyers');
  await expect(page.getByRole('checkbox', { name: 'Synthetic contact list' })).toBeChecked();

  // Leaving and coming back keeps the draft and opens the first step not done.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Agents' }).click();
  const card = page.getByRole('article', { name: 'Filter buyers' });
  await expect(card.getByText('Run status: draft')).toBeVisible();
  await expect(card.getByText('Send status: sourcing only')).toBeVisible();
  await expect(card.getByText('No counts: no run has read from a source yet.')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Run now: Filter buyers' })).toBeDisabled();
  await expect(card.getByText(/None of its sources can be fetched/).first()).toBeVisible();
  await check(page, 'agent list');
  await card.getByRole('link', { name: 'Continue setup' }).click();

  await expect(page.getByRole('heading', { name: 'Sample: Filter buyers' })).toBeVisible();
  await page.getByRole('button', { name: 'Show sample' }).click();
  const leads = page.getByRole('list', { name: 'Sample leads' }).getByRole('article');
  await expect(leads).toHaveCount(2);
  await expect(page.getByText('Contact eligibility: unknown')).toHaveCount(2);
  await page.reload();
  await expect(leads).toHaveCount(2);

  const ada = page.getByRole('article', { name: 'Ada Synthetic' });
  await ada.getByText('Evidence for Ada Synthetic').click();
  await expect(ada.getByRole('link', { name: 'Synthetic filter tender' })).toBeVisible();
  await ada.getByLabel('Verdict').selectOption('reject');
  await ada.getByLabel('Reason', { exact: true }).selectOption('role');
  await ada.getByRole('button', { name: 'Save feedback' }).click();
  await expect(ada.getByText('Saved: rejected for role.')).toBeVisible();
  const proposal = page.getByRole('region', { name: 'Proposed ICP change' });
  await expect(proposal.getByText('Add to excluded roles and titles: Intern')).toBeVisible();
  // On a long page the sidebar stays at the top of the window, with no gap above it.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect((await page.getByRole('img', { name: 'LeadUnbound' }).first().boundingBox())!.y).toBeLessThan(40);
  await page.screenshot({ path: 'test-results/screenshots/pg17/wizard-sample-scrolled-window.png' });
  await check(page, 'wizard sample');
  await proposal.getByRole('button', { name: 'Accept change' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved as a new ICP version' })).toBeVisible();
  await page.getByRole('button', { name: 'Run sample again' }).click();
  await expect(leads).toHaveCount(1);
  await expect(page.getByText('Matched against Filter operations, version 2.')).toBeVisible();

  await page.getByRole('button', { name: 'Finish: sourcing only' }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByText('No runs yet')).toBeVisible();
  await check(page, 'agent overview');
  const sections = page.getByRole('navigation', { name: 'Agent sections' });
  await sections.getByRole('link', { name: 'Activity' }).click();
  await expect(page.getByText('Nothing has run yet.')).toBeVisible();
  await sections.getByRole('link', { name: 'Leads' }).click();
  await expect(leads).toHaveCount(1);
  await sections.getByRole('link', { name: 'Sources and ICP' }).click();
  await expect(page.getByRole('checkbox', { name: 'Synthetic contact list' })).toBeChecked();
  await check(page, 'agent sources');
  await sections.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Run every (hours)').fill('24');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Run every (hours)')).toHaveValue('24');
  await check(page, 'agent settings');

  // Run, pause and resume on screen. No source may be fetched, so a stand-in answers for the agent's routes;
  // execution itself is covered by tests/integration/agents.test.ts.
  const agentId = /\/agents\/([0-9a-f-]+)\//.exec(page.url())![1]!;
  const route = `**/api/v1/workspaces/*/agents/${agentId}`;
  const real = (await (await page.request.get(`${base}/agents/${agentId}`)).json()) as { sources: Array<{ sourceId: string }> };
  const run = (status: string, error: string | null = null) => ({
    id: 'run-1', trigger: 'manual', status, error, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    fetches: [{ sourceId: real.sources[0]!.sourceId, status, error, result: status === 'succeeded' ? { received: 2, recorded: 1, known: 1, skipped: 0, excluded: 0 } : null }],
  });
  let state = { status: 'draft', runs: [] as ReturnType<typeof run>[] };
  const sent: Array<[string, unknown]> = [];
  await page.route(route, (request) =>
    request.fulfill({ json: { ...real, ...state, blockedReason: null, sources: real.sources.map((entry) => ({ ...entry, blockedReason: null })) } }),
  );
  const next: Record<string, () => typeof state> = {
    run: () => ({ status: 'running', runs: [run('running')] }),
    pause: () => ({ status: 'paused', runs: [run('cancelled')] }),
    resume: () => (sent.filter(([action]) => action === 'resume').length === 1 ? { status: 'failed', runs: [run('failed', 'source_failed')] } : { status: 'running', runs: [run('succeeded')] }),
  };
  await page.route(`${route}/*`, (request) => {
    const action = request.request().url().split('/').pop()!;
    sent.push([action, request.request().postDataJSON() as unknown]);
    state = next[action]!();
    return request.fulfill({ status: action === 'run' ? 202 : 200, json: {} });
  });
  await sections.getByRole('link', { name: 'Overview' }).click();
  await page.reload();
  await page.getByRole('button', { name: /^Run now:/ }).click();
  await expect(page.getByText('Run status: running')).toBeVisible();
  await expect(page.getByText('A run is already in progress.')).toBeVisible();
  await page.getByRole('button', { name: /^Pause:/ }).click();
  await expect(page.getByText('Run status: paused')).toBeVisible();
  await page.getByRole('button', { name: /^Resume:/ }).click();
  await expect(page.getByText('Run status: failed')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Resume:/ })).toBeDisabled();
  await page.getByRole('checkbox', { name: /I have read why/ }).check();
  await page.getByRole('button', { name: /^Resume:/ }).click();
  await expect(page.getByText('Run status: running')).toBeVisible();
  expect(sent.map(([action]) => action)).toEqual(['run', 'pause', 'resume', 'resume']);
  expect(sent[3]![1]).toEqual({ acknowledge: true });
  await sections.getByRole('link', { name: 'Activity' }).click();
  await expect(page.getByRole('list', { name: 'Runs' })).toContainText('succeeded (manual)');
  await check(page, 'agent run history');
  await page.unroute(route);
  await page.unroute(`${route}/*`);

  // A member is told who can run it. The role is changed in the browser only; the API enforces the real one.
  await page.route('**/api/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { workspaces: { role: string }[] };
    for (const workspace of body.workspaces) workspace.role = 'member';
    await route.fulfill({ response, json: body });
  });
  await sections.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await page.reload();
  await expect(page.getByText('Only an owner or admin can run or resume an agent.')).toBeVisible();
  await page.unroute('**/api/v1/me');
  expect(errors).toEqual([]);
});
