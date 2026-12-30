import { expect, test, type Page } from '@playwright/test';
import { OWNER, PASSWORD, expectAccessible, screenshot, setTheme } from './helpers.js';

const token = process.env.E2E_SETUP_TOKEN;

async function bothThemes(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expectAccessible(page, `${name} ${theme}`);
    await screenshot(page, `${name}-${theme}`);
  }
}

test('setup, demo job, invitation and member restrictions', async ({ page, browser }) => {
  expect(token, 'E2E_SETUP_TOKEN from bootstrap:token is required').toBeTruthy();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await bothThemes(page, 'setup');
  await page.getByLabel('Setup token').fill(token!);
  await page.getByLabel('Your name').fill('E2E Owner');
  await page.getByLabel('Email').fill(OWNER);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Workspace name').fill('E2E Workspace');
  await page.getByRole('button', { name: 'Create owner' }).click();
  // A new installation opens in guided setup, which leads on to the overview.
  await expect(page).toHaveURL(/\/onboarding\?step=knowledge$/);
  await page.getByRole('link', { name: 'Finish later' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('combobox', { name: 'Workspace' }).locator('option:checked')).toHaveText('E2E Workspace (owner)');

  // The background job check is a diagnostic, kept with the settings.
  await expect(page.getByRole('button', { name: 'Run demo job' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Run demo job' }).click();
  await expect(page.getByTestId('job-status')).toContainText('succeeded');
  await expect(page.getByTestId('job-status')).toContainText('Members counted: 1');

  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('No pending invitations')).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill('member@example.test');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByTestId('invite-link').textContent();

  const memberContext = await browser.newContext();
  const member = await memberContext.newPage();
  await member.goto(link!);
  await expect(member.getByLabel('Your name')).toBeVisible();
  await bothThemes(member, 'invite');
  await member.getByLabel('Your name').fill('E2E Member');
  await member.getByLabel('Choose a password').fill(PASSWORD);
  await member.getByRole('button', { name: 'Accept' }).click();
  await expect(member.getByRole('combobox', { name: 'Workspace' }).locator('option:checked')).toHaveText('E2E Workspace (member)');
  await member.getByRole('link', { name: 'Settings' }).click();
  await expect(member.getByRole('table', { name: 'Workspace members' })).toBeVisible();
  await expect(member.getByRole('table', { name: 'Workspace members' })).not.toContainText(OWNER);
  await expect(member.getByRole('columnheader', { name: 'Email' })).toHaveCount(0);
  await expect(member.getByRole('button', { name: 'Leave workspace…' })).toBeVisible();
  for (const name of ['Invite someone', 'Delete workspace', 'Rename workspace']) {
    await expect(member.getByRole('heading', { name })).toHaveCount(0);
  }
  await memberContext.close();

  await page.getByRole('button', { name: /^User menu/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await bothThemes(page, 'login');
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);
  expect(errors).toEqual([]);
});
