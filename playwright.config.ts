import { defineConfig } from '@playwright/test';

// Runs against an already started, freshly initialized stack (see docs/TESTING.md).
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000' },
});
