import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently } from './helpers.js';

test('DEMO outreach requires review of each version and explicit activation', async ({ page }) => {
  test.setTimeout(240_000);
  await signInPatiently(page, 'successor@example.test');
  const me = await (await page.request.get('/api/v1/me')).json();
  const base = '/api/v1/workspaces/' + me.workspaces[0].id;
  const agent = (await (await page.request.get(base + '/agents')).json()).items[0];
  await page.goto('/settings/senders');
  await page.getByLabel('Mailbox connection').selectOption('connect');
  await page.getByRole('button', { name: 'Save and recheck' }).click();
  await expect(page.getByText('SPF passed · DKIM passed · DMARC passed')).toBeVisible();
  await expectAccessible(page, 'DEMO sender settings');
  await page.screenshot({ path: 'test-results/senders.png', fullPage: true });
  // The edge hands the public opt-out path to the API; an unknown link changes nothing and is not cached.
  const unknown = await page.request.get('/unsubscribe/' + 'a'.repeat(43));
  expect(unknown.status()).toBe(404);
  expect(unknown.headers()['cache-control']).toBe('no-store');
  // G15: without a time zone nothing can be sent. The test sends at any hour.
  await expect(page.getByText('No time zone is set')).toBeVisible();
  // The owner's defaults are offered.
  await expect(page.getByLabel('Monday')).toBeChecked();
  await expect(page.getByLabel('Saturday')).not.toBeChecked();
  await expect(page.getByLabel('Opens at')).toHaveValue('09:00');
  await expect(page.getByLabel('Closes at')).toHaveValue('17:00');
  await page.getByLabel('Time zone').fill('Europe/Athens');
  await page.getByLabel('Saturday').check();
  await page.getByLabel('Sunday').check();
  await page.getByLabel('Opens at').fill('00:00');
  await page.getByLabel('Closes at').fill('24:00');
  await page.getByRole('button', { name: 'Save sending window' }).click();
  await expect(page.getByText('Sending window saved')).toBeVisible();
  await expect(page.getByLabel('Closes at')).toHaveValue('24:00');
  await expectAccessible(page, 'sending window');
  await page.goto('/agents/new?agent=' + agent.id + '&step=4');
  await page.getByLabel('Goal', { exact: true }).fill('DEMO pilot');
  await page.getByLabel('Tone').fill('Friendly');
  await expect(page.getByLabel('Draft language')).toHaveValue('');
  await page.getByLabel('Draft language').selectOption('en');
  // Follow-ups are steps with their own wait; the limits are those the server enforces.
  const add = page.getByRole('button', { name: 'Add follow-up' });
  await add.press('Enter');
  const wait = page.getByLabel('Hours to wait before follow-up 1');
  await expect(wait).toHaveValue('72');
  await wait.fill('12');
  await page.getByRole('button', { name: 'Save sequence' }).click();
  expect(await wait.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow)).toBe(true);
  await page.getByRole('button', { name: 'Remove follow-up 1' }).click();
  await page.getByRole('button', { name: 'Save sequence' }).click();
  await page.getByLabel('Test recipient').selectOption({ label: 'review@example.test' });
  await page.getByLabel('Subject', { exact: true }).fill('DEMO invitation');
  await page.getByLabel('Message', { exact: true }).fill('Would a short demo help?');
  await page.getByRole('button', { name: 'Save pending draft' }).click();
  await expect(page.getByText('Step 1 · Version 1 · pending')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve version' })).toBeDisabled();
  const c = (await (await page.request.get(base + '/campaigns')).json()).items[0];
  const granted = await page.request.post(base + '/contacts/' + c.enrollments[0].contactId + '/permissions', {
    headers: { origin: new URL(page.url()).origin },
    data: { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO test only'] },
  });
  expect(granted.status()).toBe(201);
  await page.goto('/review');
  await expect(page.getByRole('button', { name: 'Approve version' })).toBeEnabled();
  await expectAccessible(page, 'DEMO draft review');
  await page.screenshot({ path: 'test-results/draft-review.png', fullPage: true });
  await page.getByRole('button', { name: 'Approve version' }).click();
  await expect(page.getByRole('button', { name: 'Approve version' })).toHaveCount(0);
  await page.goto('/agents/' + agent.id + '/campaign');
  await expect(page.getByText('Step 1 · Version 1 · approved')).toBeVisible();
  await page.getByText('Edit message', { exact: true }).click();
  await page.getByLabel('Edit body').fill('Would a product demonstration help?');
  await page.getByRole('button', { name: 'Save new version' }).click();
  await expect(page.getByText('Step 1 · Version 2 · pending')).toBeVisible();
  await page.getByRole('button', { name: 'Approve version' }).click();
  await expect(page.getByText('Step 1 · Version 2 · approved')).toBeVisible();
  await expectAccessible(page, 'DEMO campaign');
  await page.screenshot({ path: 'test-results/campaign.png', fullPage: true });
  await page.getByRole('link', { name: 'Continue to checklist' }).click();
  await expect(page.getByRole('button', { name: 'Activate campaign' })).toBeVisible();
  const requirements = page.getByRole('list', { name: 'Requirements to send' }).getByRole('listitem');
  await expect(requirements).toHaveCount(7);
  await expect(requirements.filter({ hasText: 'Done' })).toHaveCount(7);
  await expect(page.getByRole('status').filter({ hasText: 'Ready to activate' })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, 'DEMO checklist ' + theme);
    await page.screenshot({ path: 'test-results/checklist-' + theme + '.png', fullPage: true });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'outreach checklist');
  await page.screenshot({ path: 'test-results/checklist-phone.png', fullPage: true });
  await page.getByRole('button', { name: 'Activate campaign' }).click();
  // The journey's writes can use up the client's allowance for one minute; then this waits it out.
  if (await page.getByText('Too many attempts').waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await page.waitForTimeout(61_000);
    await page.getByRole('button', { name: 'Activate campaign' }).click();
  }
  await expect.poll(async () => (await (await page.request.get(base + '/campaigns/' + c.id)).json()).items[0].state).toBe('completed');
  await page.getByRole('button', { name: 'Refresh campaign' }).click();
  await expect(page.getByText(/DEMO · completed/)).toBeVisible();
  await page.goto('/agents/' + agent.id + '/overview');
  await expect(page.getByText('Send status: DEMO campaign completed')).toBeVisible();
  await page.goto('/campaigns');
  await expect(page.getByRole('link', { name: /DEMO pilot/ })).toBeVisible();
  await expectNoPageScroll(page, 'campaign list');
  await page.screenshot({ path: 'test-results/campaigns-phone.png', fullPage: true });
});
