import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client, reset, startApp, type App } from './helpers.js';

let app: App | undefined;
beforeAll(reset);
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const signIn = (client: Client, headers: Record<string, string>) =>
  client.request('POST', '/api/auth/sign-in/email', { email: 'x@example.test', password: 'wrong-password-value' }, headers);

async function attempts(count: number, headers: (i: number) => Record<string, string>) {
  const client = new Client(app!.url);
  const statuses: number[] = [];
  for (let i = 0; i < count; i++) statuses.push((await signIn(client, headers(i))).status);
  return statuses;
}

const limitedAfterTen = (statuses: number[]) => {
  expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
  expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
};

const setupGuess = (client: Client, headers: Record<string, string>) =>
  client.request(
    'POST',
    '/api/v1/setup',
    { token: 'guess', email: 'a@example.test', name: 'a', password: 'long-enough-password', workspaceName: 'a' },
    headers,
  );

describe('without a trusted proxy', () => {
  it('ignores every forwarding header', async () => {
    app = await startApp(true);
    limitedAfterTen(await attempts(14, (i) => ({ 'x-forwarded-for': `203.0.113.${i}`, 'x-osp-client-ip': `198.51.100.${i}` })));
  });
});

describe('behind a trusted proxy', () => {
  it('limits each forwarded client independently', async () => {
    app = await startApp(true, ['127.0.0.1']);
    limitedAfterTen(await attempts(12, () => ({ 'x-forwarded-for': '203.0.113.1' })));
    expect(await attempts(1, () => ({ 'x-forwarded-for': '203.0.113.2' }))).toEqual([401]);
  });

  it('uses the address the proxy appended, not what the client prepended', async () => {
    app = await startApp(true, ['127.0.0.1']);
    limitedAfterTen(await attempts(14, (i) => ({ 'x-forwarded-for': `198.51.100.${i}, 203.0.113.9` })));
  });

  it('isolates the token endpoints per client too', async () => {
    app = await startApp(true, ['127.0.0.1']);
    const client = new Client(app.url);
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await setupGuess(client, { 'x-forwarded-for': '203.0.113.1' })).status;
    expect(last).toBe(429);
    expect((await setupGuess(client, { 'x-forwarded-for': '203.0.113.2' })).status).toBe(403);
  });
});
