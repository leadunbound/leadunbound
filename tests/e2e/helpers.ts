import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'e2e-only-password-123';
export const OWNER = 'owner@example.test';

export async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: `test-results/screenshots/p01b/${name}.png`, fullPage: true, animations: 'disabled' });
}

export async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  // Colours fade between themes; a contrast scan made mid-fade reports colours that no one is shown.
  // Finish them rather than wait: a transition that never reports its end held a CI run until the test timed out.
  await page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition).forEach((a) => a.finish()));
}

/** Automated WCAG A/AA rules only; it does not replace a manual audit. */
export async function expectAccessible(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), label).toEqual([]);
}

export async function expectNoPageScroll(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, label).toBeLessThanOrEqual(0);
}

export async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

/** The earlier files can use up the edge's sign-in allowance; then this waits out its minute. */
export async function signInPatiently(page: Page, email: string) {
  await signIn(page, email).catch(async () => {
    await expect(page.getByRole('alert').filter({ hasText: 'Too many requests' })).toBeVisible();
    await page.waitForTimeout(61_000);
    await signIn(page, email);
  });
}

/**
 * Every journey reaches the server as one client, which may make 20 limited writes a minute, so a journey that writes
 * starts on a fresh allowance. The limit itself is tested by the integration suite.
 */
export const freshAllowance = (page: Page) => page.waitForTimeout(61_000);
