/** G2: password change, password reset and email verification by system mail. Synthetic accounts, captured mail. */
import { startWorker } from '@osp/worker';
import pg from 'pg';
import { certificate, smtpServer } from '../fixtures/smtp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_URL, urls, valkeyUrl } from './env.js';
import { admin, Client, PASSWORD, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let worker: Awaited<ReturnType<typeof startWorker>>;
let mail: Array<{ to: string; subject: string; body: string }> = [];
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  mail = [];
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'account-' + crypto.randomUUID(), pollMs: 50, appUrl: APP_URL, demoMailbox: (message) => { mail.push(message); return 'accepted'; } });
});
afterEach(async () => {
  await worker.close();
});

const NEW = 'another-long-passphrase';
const anonymous = () => new Client(app.url);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function delivered(count: number) {
  for (let i = 0; i < 60 && mail.length < count; i++) await pause(50);
  await pause(150);
  expect(mail.length).toBe(count);
  return mail[count - 1]!;
}
const linkIn = (body: string, path: string) => {
  const found = new RegExp(`${APP_URL}${path}#(\\S+)`).exec(body);
  expect(found, body).not.toBeNull();
  return found![1]!;
};
const signedIn = async (client: Client) => (await client.request('GET', '/api/v1/me')).status === 200;
const ask = (email: string) => anonymous().request('POST', '/api/v1/account/password-reset', { email });
const confirm = (token: string, password = NEW) => anonymous().request('POST', '/api/v1/account/password-reset/confirm', { token, password });

describe('changing a password', () => {
  it('needs the current one, ends every other session and keeps this one', async () => {
    const other = new Client(app.url);
    await other.signIn(a.email);
    const change = (current: string, password: string) => a.owner.request('POST', '/api/v1/me/password', { current, password });
    expect((await change('wrong-password-entirely', NEW)).status).toBe(403);
    expect((await change(PASSWORD, 'short')).status).toBe(422);
    expect((await change(PASSWORD, NEW)).status).toBe(204);
    expect(await signedIn(a.owner)).toBe(true);
    expect(await signedIn(other)).toBe(false);
    expect((await anonymous().signIn(a.email)).status).not.toBe(200);
    expect((await anonymous().signIn(a.email, NEW)).status).toBe(200);
    expect(await admin("SELECT action, target_id FROM audit_logs WHERE action = 'account.password_changed'")).toEqual([{ action: 'account.password_changed', target_id: a.userId }]);
  });

  it('stops after five wrong guesses at the current password', async () => {
    const answers: number[] = [];
    for (let i = 0; i < 6; i++) answers.push((await a.owner.request('POST', '/api/v1/me/password', { current: 'wrong-password-entirely', password: NEW })).status);
    expect(answers).toEqual([403, 403, 403, 403, 403, 429]);
  });
});

describe('resetting a password', () => {
  it('answers the same for a known and an unknown address, and mails only the known one', async () => {
    const [known, unknown] = [await ask('OWNER-A@example.test'), await ask('nobody@example.test')];
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    expect(known.status).toBe(202);
    expect((await delivered(1)).to).toBe(a.email);
    expect(await admin('SELECT 1 FROM system_mail')).toEqual([]);
  });

  it('sets the password once, ends every session and refuses a sign-in that began earlier', async () => {
    await ask(a.email);
    const token = linkIn((await delivered(1)).body, '/password-reset/confirm');
    // Only its hash is kept.
    expect(JSON.stringify(await admin('SELECT * FROM verifications'))).not.toContain(token);
    expect((await confirm(token, 'short')).status).toBe(422);
    expect((await confirm(token)).status).toBe(204);
    expect(await signedIn(a.owner)).toBe(false);
    expect((await confirm(token)).body.error.code).toBe('link_invalid');
    expect((await anonymous().signIn(a.email, NEW)).status).toBe(200);
    expect((await admin<{ n: number }>('SELECT sessions_epoch AS n FROM users'))[0]!.n).toBeGreaterThan(0);
  });

  it('accepts only the newest link, and none after 30 minutes', async () => {
    await ask(a.email);
    const first = linkIn((await delivered(1)).body, '/password-reset/confirm');
    await ask(a.email);
    const second = linkIn((await delivered(2)).body, '/password-reset/confirm');
    expect((await confirm(first)).status).toBe(400);
    await admin("UPDATE verifications SET expires_at = now() - interval '1 second'");
    expect((await confirm(second)).status).toBe(400);
  });

  it('sends one address no more than three links in half an hour', async () => {
    for (let i = 0; i < 5; i++) {
      await ask(a.email);
      await pause(100);
    }
    await delivered(3);
  });
});

describe('verifying an email address', () => {
  const account = async () => (await a.owner.request('GET', '/api/v1/me/account')).body;

  it('marks the address verified from the mailed link, and a reset link cannot do it', async () => {
    expect(await account()).toEqual({ email: a.email, emailVerified: false });
    await ask(a.email);
    const resetToken = linkIn((await delivered(1)).body, '/password-reset/confirm');
    expect((await a.owner.request('POST', '/api/v1/me/email-verification')).status).toBe(202);
    const token = linkIn((await delivered(2)).body, '/verify-email');
    const verify = (value: string) => anonymous().request('POST', '/api/v1/account/email-verification/confirm', { token: value });
    expect((await verify(resetToken)).status).toBe(400);
    expect((await confirm(token)).status).toBe(400);
    expect((await verify(token)).status).toBe(204);
    expect(await account()).toEqual({ email: a.email, emailVerified: true });
    expect(await signedIn(a.owner)).toBe(true);
  });
});

describe('what the API can queue', () => {
  it('is a fixed message to the account’s own address: the queue holds no address and no link', async () => {
    await worker.close();
    await ask(a.email);
    for (let i = 0; i < 40 && !(await admin('SELECT 1 FROM system_mail')).length; i++) await pause(50);
    const [queued] = await admin('SELECT * FROM system_mail');
    expect(Object.keys(queued!).sort()).toEqual(['created_at', 'expires_at', 'id', 'kind', 'token', 'user_id']);
    const api = new pg.Client({ connectionString: urls.app });
    await api.connect();
    try {
      const insert = (user: string, token: string) => api.query("INSERT INTO system_mail (user_id, kind, token, expires_at) VALUES ($1, 'password_reset', $2, now() + interval '1 hour')", [user, token]);
      await expect(insert('nobody', 'a'.repeat(43))).rejects.toThrow(/foreign key/);
      await expect(insert(a.userId, 'https://attacker.example/?' + 'a'.repeat(30))).rejects.toThrow(/check constraint/);
      await expect(api.query('SELECT * FROM system_mail')).rejects.toThrow(/permission denied/);
    } finally {
      await api.end();
    }
  });

  it('goes through the system mail server when one is configured, and never through the campaign mailbox', async () => {
    await worker.close();
    const tls = certificate();
    const server = await smtpServer(tls, 'starttls');
    worker = await startWorker({
      databaseUrl: urls.worker, valkeyUrl, queueName: 'account-' + crypto.randomUUID(), pollMs: 50, appUrl: APP_URL,
      demoMailbox: (message) => { mail.push(message); return 'accepted'; },
      systemMail: { host: 'localhost', port: server.port, tls: 'starttls', user: 'mailer', password: 'synthetic-password', from: 'no-reply@example.test', ca: tls.cert },
    });
    try {
      await ask(a.email);
      await expect.poll(() => server.received.length, { timeout: 8000 }).toBe(1);
      expect(server.received[0]).toMatchObject({ to: [a.email], secure: true });
      expect(mail).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
