/** DEMO P06: a reply sent over real SMTP to the stack's test mail server, then the inbox, reports, audit and webhooks. */
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { expectAccessible, expectNoPageScroll, setTheme, signInPatiently, freshAllowance } from './helpers.js';

const nodemailer = createRequire(new URL('../../apps/worker/package.json', import.meta.url))('nodemailer');

test('DEMO reply stops the sequence, is held for a person and shows in the reports', async ({ page }) => {
  test.setTimeout(300_000);
  await freshAllowance(page);
  await signInPatiently(page, 'successor@example.test');
  const me = await (await page.request.get('/api/v1/me')).json();
  const base = '/api/v1/workspaces/' + me.workspaces[0].id;

  // The message of the previous journey went over SMTP; its recipient answers.
  const mail = nodemailer.createTransport({ host: '127.0.0.1', port: Number(process.env.TEST_MAIL_PORT ?? 3399), secure: false, ignoreTLS: true });
  await mail.sendMail({ from: 'review@example.test', to: 'demo@example.test', subject: 'Re: DEMO invitation', text: 'Yes, a demonstration would help. When?' });
  await expect.poll(async () => (await (await page.request.get(base + '/inbox')).json()).items.length, { timeout: 30_000 }).toBe(1);

  await page.goto('/inbox');
  await expect(page.getByText('Waiting for a decision')).toBeVisible();
  await expectAccessible(page, 'inbox');
  await page.screenshot({ path: 'test-results/inbox.png', fullPage: true });
  await page.getByRole('link', { name: 'review@example.test' }).click();
  await expect(page.getByText('Yes, a demonstration would help. When?')).toBeVisible();
  await page.getByLabel('Correct the label').selectOption('interested');
  await expect(page.getByText('Label: Interested, set by a person')).toBeVisible();
  await page.getByLabel('Reply', { exact: true }).fill('Here are two times for a demonstration.');
  await page.getByRole('button', { name: 'Send reply' }).click();
  // The earlier journeys and this one share a minute's allowance of writes; a refusal says so and is tried again.
  const limited = page.getByRole('alert').filter({ hasText: 'Too many attempts' });
  await expect(limited.or(page.getByText('Reply queued'))).toBeVisible();
  if (await limited.isVisible()) {
    await page.waitForTimeout(61_000);
    await page.getByRole('button', { name: 'Send reply' }).click();
    await expect(page.getByText('Reply queued')).toBeVisible();
  }
  await expect(page.getByLabel('Reply', { exact: true })).toHaveValue('');
  // Day one of the ramp allows one message, and the campaign used it: the reply is refused, and says so.
  await expect.poll(async () => {
    await page.getByRole('button', { name: 'Check again' }).click();
    return page.getByText(/Not sent · budget/).count();
  }, { timeout: 30_000 }).toBe(1);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, 'conversation ' + theme);
    await page.screenshot({ path: 'test-results/conversation-' + theme + '.png', fullPage: true });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageScroll(page, 'conversation');
  await page.screenshot({ path: 'test-results/conversation-phone.png', fullPage: true });
  // While the reply is held, another agent's checklist says so for the same address, and activation is refused.
  await freshAllowance(page);
  const origin = new URL(page.url()).origin;
  const conversationUrl = page.url();
  const send = async (path: string, data: unknown) => {
    const response = await page.request.post(base + path, { data, headers: { origin } });
    expect(response.ok(), path).toBe(true);
    return (await response.json()) as { id: string };
  };
  const contacts = (await (await page.request.get(base + '/campaigns')).json()).contacts as { id: string; email: string }[];
  const second = await send('/agents', { name: 'DEMO second agent' });
  const campaign = await send('/campaigns', { agentId: second.id, language: 'en', goal: 'DEMO follow-up', tone: 'Friendly', budget: 1, delays: [0] });
  await send(`/campaigns/${campaign.id}/drafts`, { contactId: contacts.find((contact) => contact.email === 'review@example.test')!.id, step: 1, subject: 'DEMO again', body: 'Would another time suit?' });
  await page.goto(`/agents/new?agent=${second.id}&step=5`);
  const hold = page.getByRole('list', { name: 'Requirements to send' }).getByRole('listitem').filter({ hasText: 'Replies waiting for a decision' });
  await expect(hold).toContainText('Missing');
  await expect(hold).toContainText('A reply from review@example.test is waiting for a decision');
  await expect(hold.getByRole('link', { name: 'Open the inbox' })).toHaveAttribute('href', '/inbox');
  await expect(page.getByRole('status').filter({ hasText: 'Not ready' })).toBeVisible();
  await page.getByRole('button', { name: 'Activate campaign' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /waiting for a decision/ })).toBeVisible();
  await page.goto(conversationUrl);
  await page.getByRole('button', { name: 'Allow contact again' }).click();
  await expect(page.getByText('Waiting for a decision')).toHaveCount(0);

  await page.goto('/analytics');
  const results = page.getByRole('table', { name: 'Message results' });
  await expect(results.getByRole('row').filter({ hasText: 'Replied' })).toContainText('100% of sent');
  await expectNoPageScroll(page, 'reports');
  await expectAccessible(page, 'reports');
  await page.screenshot({ path: 'test-results/reports-phone.png', fullPage: true });

  await page.goto('/activity');
  await page.getByRole('button', { name: 'Count by event' }).click();
  await expect(page.getByRole('list', { name: 'Activity report' })).toContainText('Reply received: 1');
  const csv = await page.request.get(base + '/activity/export');
  expect(csv.headers()['content-type']).toContain('text/csv');
  await expectNoPageScroll(page, 'activity report');
  await page.screenshot({ path: 'test-results/activity-phone.png', fullPage: true });

  await page.goto('/settings/audit');
  await expect(page.getByRole('table', { name: 'Audit trail' })).toBeVisible();
  await expectNoPageScroll(page, 'audit trail');
  await expectAccessible(page, 'audit trail');
  await page.screenshot({ path: 'test-results/audit-phone.png', fullPage: true });

  await page.goto('/settings/integrations');
  await page.getByLabel('HTTPS address').fill('https://hooks.example.test/in');
  await page.getByRole('button', { name: 'Add endpoint' }).click();
  await expect(page.getByTestId('endpoint-secret')).toBeVisible();
  await expect(page.getByText(/Delivery is off on this server/)).toBeVisible();
  await expectNoPageScroll(page, 'integrations');
  await expectAccessible(page, 'integrations with a webhook');
  await page.screenshot({ path: 'test-results/webhooks-phone.png', fullPage: true });
  await page.getByRole('button', { name: 'Remove https://hooks.example.test/in' }).click();
  await expect(page.getByRole('list', { name: 'Webhook endpoints' }).getByRole('listitem')).toHaveCount(0);

  const api = await page.request.get('/api/v1/openapi.json');
  expect((await api.json()).openapi).toBe('3.1.0');
});
