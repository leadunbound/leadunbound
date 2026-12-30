import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { completeSetup, issueBootstrapToken } from '@osp/auth';
import { APP_URL } from './env.js';
import { Client, PASSWORD, admin, reset, setupOwner, startApp, type App } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); });
beforeEach(reset);

const setupBody = (token: string, email = 'first@example.test') =>
  ({ token, email, name: 'First', password: PASSWORD, workspaceName: 'First' });

describe('health', () => {
  it('reports live and ready', async () => {
    const client = new Client(app.url);
    expect((await client.request('GET', '/api/v1/health/live')).status).toBe(200);
    expect((await client.request('GET', '/api/v1/health/ready')).status).toBe(200);
  });
});

describe('first-owner bootstrap', () => {
  it('rejects a wrong or absent token', async () => {
    const client = new Client(app.url);
    expect((await client.request('POST', '/api/v1/setup', setupBody('nope'))).status).toBe(403);
    await issueBootstrapToken(app.db);
    expect((await client.request('POST', '/api/v1/setup', setupBody('nope'))).status).toBe(403);
    expect(await admin('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('rejects an expired token', async () => {
    const token = await issueBootstrapToken(app.db);
    await admin("UPDATE instance_state SET bootstrap_expires_at = now() - interval '1 second'");
    expect((await new Client(app.url).request('POST', '/api/v1/setup', setupBody(token))).status).toBe(403);
  });

  it('succeeds once, then can never be repeated', async () => {
    const token = await issueBootstrapToken(app.db);
    const client = new Client(app.url);
    expect((await client.request('POST', '/api/v1/setup', setupBody(token))).status).toBe(201);
    expect((await client.request('POST', '/api/v1/setup', setupBody(token, 'second@example.test'))).status).toBe(403);
    await expect(issueBootstrapToken(app.db)).rejects.toThrow(/already has an owner/);
    expect((await client.request('GET', '/api/v1/setup')).body).toEqual({ required: false });
    expect(await admin('SELECT 1 FROM users')).toHaveLength(1);
  });

  it('allows only one of concurrent attempts', async () => {
    const token = await issueBootstrapToken(app.db);
    const results = await Promise.allSettled(
      ['one', 'two', 'three', 'four'].map((n) => completeSetup(app.db, setupBody(token, `${n}@example.test`))),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await admin('SELECT 1 FROM users')).toHaveLength(1);
    expect(await admin('SELECT 1 FROM workspaces')).toHaveLength(1);
  });

  it('stores neither the token nor the password in clear text', async () => {
    const token = await issueBootstrapToken(app.db);
    const [state] = await admin<{ bootstrap_token_hash: string }>('SELECT bootstrap_token_hash FROM instance_state');
    expect(state?.bootstrap_token_hash).not.toBe(token);
    await new Client(app.url).request('POST', '/api/v1/setup', setupBody(token));
    const [account] = await admin<{ password: string }>('SELECT password FROM accounts');
    expect(account?.password).not.toContain(PASSWORD);
  });
});

describe('sessions', () => {
  it('has no public sign-up', async () => {
    const response = await new Client(app.url).request('POST', '/api/auth/sign-up/email', {
      email: 'intruder@example.test', password: PASSWORD, name: 'x',
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await admin('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('rejects anonymous, forged and wrong-password access', async () => {
    const { email } = await setupOwner(app);
    const client = new Client(app.url);
    expect((await client.request('GET', '/api/v1/me')).status).toBe(401);
    client.cookie = 'better-auth.session_token=forged.signature';
    expect((await client.request('GET', '/api/v1/me')).status).toBe(401);
    expect((await new Client(app.url).signIn(email, 'wrong-password-value')).status).toBe(401);
  });

  it('issues an HttpOnly, SameSite cookie', async () => {
    const { email } = await setupOwner(app);
    const response = await new Client(app.url).signIn(email);
    const cookie = response.headers.getSetCookie().join();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('rejects an expired session', async () => {
    const { owner } = await setupOwner(app);
    expect((await owner.request('GET', '/api/v1/me')).status).toBe(200);
    await admin("UPDATE sessions SET expires_at = now() - interval '1 second'");
    expect((await owner.request('GET', '/api/v1/me')).status).toBe(401);
  });

  it('rejects a session after sign-out, even if the cookie is replayed', async () => {
    const { owner } = await setupOwner(app);
    const stolen = owner.cookie;
    expect((await owner.request('POST', '/api/auth/sign-out', {})).status).toBe(200);
    const replay = new Client(app.url);
    replay.cookie = stolen;
    expect((await replay.request('GET', '/api/v1/me')).status).toBe(401);
  });

  it('rejects state changes from another origin', async () => {
    const { owner, workspaceId } = await setupOwner(app);
    for (const origin of ['http://evil.example', 'null', `${APP_URL}.evil.example`]) {
      const response = await owner.request('PATCH', `/api/v1/workspaces/${workspaceId}`, { name: 'x' }, { origin });
      expect(response.status).toBe(403);
    }
  });

  it('rejects cross-origin calls to the auth endpoints', async () => {
    const { owner, email } = await setupOwner(app);
    const origin = 'http://evil.example';
    expect((await owner.request('POST', '/api/auth/sign-out', {}, { origin })).status).toBe(403);
    const signIn = await new Client(app.url).request('POST', '/api/auth/sign-in/email', { email, password: PASSWORD }, { origin });
    expect(signIn.status).toBe(403);
    expect((await owner.request('GET', '/api/v1/me')).status).toBe(200);
  });

  it('returns typed errors without internals', async () => {
    const { owner } = await setupOwner(app);
    const invalid = await owner.request('POST', '/api/v1/workspaces', { name: '', extra: true });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('validation_failed');
    expect(JSON.stringify(invalid.body)).not.toMatch(/at |prisma/i);
  });
});
