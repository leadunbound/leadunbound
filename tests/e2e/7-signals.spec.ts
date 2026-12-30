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

test('the feed is filtered, ordered by priority and triaged, and an ICP changes only on accept', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInPatiently(page, OWNER);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Discover' }).click();
  // The overview says "No signals yet" too, so wait for the feed's own address first.
  await expect(page).toHaveURL(/\/signals$/);
  await expect(page.getByText('No signals yet')).toBeVisible();

  // Synthetic records, entered through the API: no source can be set up on a screen yet.
  const me = (await (await page.request.get('/api/v1/me')).json()) as { workspaces: { id: string }[] };
  const base = `/api/v1/workspaces/${me.workspaces[0]!.id}`;
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${base}${path}`, { data, headers });
    expect(response.status(), path).toBe(201);
    return (await response.json()) as { id: string };
  };
  const source = await post('/sources', { name: 'Synthetic bulletin', kind: 'manual' });
  const today = new Date().toISOString().slice(0, 10);
  const report = (title: string, more: Record<string, unknown>) =>
    post('/signals', { sourceId: source.id, title, url: `https://news.example.test/${encodeURIComponent(title)}`, eventDate: today, ...more });
  const tenderId = await report('Water tender <b>DE</b>', { country: 'DE', type: 'public_tender', excerpt: 'Synthetic excerpt' });
  const pumpId = await report('Pump launch FR', { country: 'FR', type: 'product_announcement' });
  // An ICP matches the country of a linked company, never that of the event.
  await post(`/signals/${tenderId.id}/convert`, { name: 'Synthetic Utility', country: 'DE' });
  await post(`/signals/${pumpId.id}/convert`, { name: 'Synthetic Pumps', country: 'FR' });
  await report('Undated news', { type: 'hiring' });
  const criteria = { titles: [], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] };
  await post('/icps', { name: 'German utilities', criteria });
  await page.reload();

  // Less common filters are folded away until asked for.
  await expect(page.getByLabel('From date')).toBeHidden();
  await page.getByText('More filters').click();
  await expect(page.getByLabel('From date')).toBeVisible();
  await page.getByLabel('Match against').selectOption({ label: 'German utilities' });
  const items = page.getByRole('list', { name: 'Signals' }).getByRole('article');
  await expect(items).toHaveCount(3);
  await expect(items.locator('h2')).toHaveText(['Water tender <b>DE</b>', 'Undated news', 'Pump launch FR']);
  const tender = page.getByRole('article', { name: 'Water tender <b>DE</b>' });
  await expect(tender.getByText('ICP match', { exact: true })).toBeVisible();
  await expect(tender.getByText(/^Priority: ICP: match/)).toBeVisible();
  await expect(tender.getByRole('link', { name: 'Open original source' })).toHaveAttribute('rel', 'noopener noreferrer');
  await tender.getByText('Matched ICP criteria').click();
  await expect(tender.getByText('Criterion, passes: Wanted company country: DE')).toBeVisible();

  await page.getByRole('button', { name: 'Evidence for Water tender <b>DE</b>' }).click();
  const panel = page.getByRole('dialog', { name: 'Evidence' });
  await expect(panel.getByText('Synthetic bulletin')).toBeVisible();
  await bothThemes(page, 'evidence panel');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Evidence for Water tender <b>DE</b>' })).toBeFocused();

  await page.getByRole('button', { name: 'Save Water tender <b>DE</b>' }).click();
  await expect(tender.getByText('Saved', { exact: true })).toBeVisible();

  await bothThemes(page, 'signal feed');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'signal feed at 375');
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByLabel('Search text').fill('nothing like this');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(items).toHaveCount(3);

  // Dismissing offers a change to the ICP; nothing changes until it is accepted.
  await page.getByRole('button', { name: 'Dismiss Pump launch FR' }).click();
  await page.getByRole('dialog', { name: 'Dismiss signal?' }).getByLabel('Reason').selectOption('location');
  await page.getByRole('dialog', { name: 'Dismiss signal?' }).getByRole('button', { name: 'Dismiss' }).click();
  const change = page.getByRole('dialog', { name: 'Change an ICP too?' });
  await change.getByLabel('ICP').selectOption({ label: 'German utilities' });
  await expect(change.getByText('Proposed: Add to excluded countries: FR')).toBeVisible();
  const version = async () => {
    const { items: icps } = (await (await page.request.get(`${base}/icps`)).json()) as { items: { name: string; version: number }[] };
    return icps.find((icp) => icp.name === 'German utilities')!.version;
  };
  expect(await version()).toBe(1);
  await bothThemes(page, 'ICP change');
  await change.getByRole('button', { name: 'Accept change' }).click();
  await expect(change).toBeHidden();
  expect(await version()).toBe(2);
  await expect(items).toHaveCount(2);

  await page.getByRole('button', { name: 'Convert Undated news to a company' }).click();
  const convert = page.getByRole('dialog', { name: 'Convert to a company' });
  await convert.getByLabel('Company name').fill('Synthetic Works');
  await convert.getByLabel('Country code (optional)').fill('de');
  await bothThemes(page, 'convert');
  await convert.getByRole('button', { name: 'Create company' }).click();
  const news = page.getByRole('article', { name: 'Undated news' });
  await expect(news.getByText('Company: Synthetic Works (country DE, identity confirmed)')).toBeVisible();
  await expect(news.getByText('ICP match', { exact: true })).toBeVisible();

  // An Owner corrects the company; the match follows, and the signal says what was recorded before.
  await page.getByRole('button', { name: 'Evidence for Undated news' }).click();
  await panel.getByText('Correct company Synthetic Works').click();
  await panel.getByLabel('Company country code').fill('fr');
  await bothThemes(page, 'company correction');
  await panel.getByRole('button', { name: 'Save company' }).click();
  await expect(panel).toBeHidden();
  await expect(news.getByText('No ICP match', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Evidence for Undated news' }).click();
  await panel.getByText('Correct signal').click();
  await panel.getByLabel('Event country code').fill('at');
  await panel.getByRole('button', { name: 'Save signal' }).click();
  await expect(panel).toBeHidden();
  await expect(news.getByText(/Event country AT/)).toBeVisible();
  await page.getByRole('button', { name: 'Evidence for Undated news' }).click();
  await expect(panel.getByText('Corrected. Originally recorded: event country unknown.')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByLabel('State').selectOption('dismissed');
  await expect(items).toHaveCount(1);
  await page.getByRole('button', { name: 'Restore Pump launch FR' }).click();
  await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  expect(errors).toEqual([]);
});
