/**
 * DEMO synthetic R-39: a database that was put back to an earlier state serves and sends nothing until an operator
 * reconciles it. The evidence that it went back is a marker kept outside the database.
 */
import { createApp } from '@osp/api';
import { ledger, reconcile, adopt, type Ledger } from '@osp/database/restore';
import { startWorker } from '@osp/worker';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_URL, SECRET, SUPPRESSION_KEY, urls, valkeyUrl, WEBHOOK_KEY } from './env.js';
import { admin, Client, PASSWORD, reset, setupOwner, type App, type Tenant } from './helpers.js';

const { Redis } = createRequire(new URL('../../apps/worker/package.json', import.meta.url))('ioredis') as typeof import('../../apps/worker/node_modules/ioredis/built/index.js');
const redis = new Redis(valkeyUrl);
const marker = () => redis.get('osp:installation');
let app: App;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
let a: Tenant;

beforeAll(async () => {
  await reset();
  await redis.del('osp:installation');
  app = await createApp({
    databaseUrl: urls.app, secret: SECRET, appUrl: APP_URL, port: 0, host: '127.0.0.1', authRateLimit: false,
    suppressionKey: SUPPRESSION_KEY, webhookKey: WEBHOOK_KEY, restoreGuard: { valkeyUrl, everyMs: 0 },
  });
});
afterAll(async () => {
  await app.close();
  redis.disconnect();
});
beforeEach(async () => {
  await reset();
  await redis.del('osp:installation');
  a = await setupOwner(app);
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});

const me = () => a.owner.request('GET', '/api/v1/me');
const held = async () => {
  const answer = await me();
  expect([answer.status, answer.body.error?.code]).toEqual([503, 'restore_hold']);
};
/** What a restore of an earlier backup does to the counter. */
const rewind = () => admin('UPDATE installation_state SET sequence = 0');
const run = (taken: Ledger | null, acceptLostAfter: string | undefined = taken?.takenAt ?? 'backup') =>
  reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'restore test', confirm: true, acceptLostAfter });
const take = async () => JSON.parse(JSON.stringify(await ledger(urls.migrator))) as Ledger;

describe('the API', () => {
  it('serves a new installation and keeps a marker outside the database', async () => {
    expect((await me()).status).toBe(200);
    expect(await marker()).toMatch(/^[0-9a-f-]{36}:\d+$/);
  });

  it.each([
    ['the database went back', rewind],
    ['the marker is gone, as after the documented restore', () => redis.del('osp:installation')],
    ['the database is another one', () => admin('UPDATE installation_state SET epoch = gen_random_uuid()')],
  ])('holds when %s, for every request but the health checks', async (_, change) => {
    await me();
    await change();
    await held();
    expect((await new Client(app.url).signIn('owner-a@example.test', PASSWORD)).body.error.code).toBe('restore_hold');
    expect((await a.owner.request('POST', '/api/v1/invitations/accept', { token: 'x' })).status).toBe(503);
    expect((await a.owner.request('GET', '/api/v1/health/ready')).status).toBe(200);
    // Asking again changes nothing.
    await held();
  });

  it('serves again once reconciled', async () => {
    await me();
    const taken = await take();
    await rewind();
    await held();
    await run(taken);
    expect((await a.owner.signIn('owner-a@example.test')).status).toBe(200);
    expect((await me()).status).toBe(200);
  });

  it('serves again when the operator states that nothing was restored', async () => {
    await me();
    await redis.del('osp:installation');
    await held();
    await adopt(urls.migrator, { operator: 'drill', reason: 'valkey was emptied' });
    expect((await me()).status).toBe(200);
  });
});

describe('reconciling', () => {
  it.each([['a ledger', true], ['no ledger', false]])('with %s changes nothing until the operator accepts what it cannot restore', async (_, withLedger) => {
    const taken = withLedger ? await take() : null;
    for (const given of [undefined, 'yes', new Date(0).toISOString()]) {
      await expect(reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'test', confirm: true, acceptLostAfter: given })).rejects.toThrow(/accept-lost-after/);
    }
    expect((await admin('SELECT count(*)::int AS n FROM sessions'))[0]).not.toEqual({ n: 0 });
    const dry = await reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'test' });
    expect(dry.acknowledge).toBe(taken?.takenAt ?? 'backup');
    await run(taken);
  });

  it('refuses a ledger older than what the database holds', async () => {
    const taken = await take();
    await a.owner.request('POST', `/api/v1/workspaces/${a.workspaceId}/sources`, { name: 'DEMO later', kind: 'manual' });
    await expect(run(taken)).rejects.toThrow(/older than the backup/);
  });
});

it('the worker does nothing while held, and goes on once reconciled', async () => {
  await me();
  await rewind();
  await redis.set('osp:installation', `${(await admin('SELECT epoch FROM installation_state'))[0]!.epoch}:1000`);
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `jobs-${crypto.randomUUID()}`, pollMs: 30, restoreGuard: { everyMs: 0 } });
  await adoptedJob();
});
async function adoptedJob() {
  const taken = await take();
  await admin("INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, created_by_id, updated_at) SELECT gen_random_uuid(), $1, 'demo.count-members', 'queued', gen_random_uuid()::text, user_id, now() FROM memberships WHERE workspace_id = $1 LIMIT 1", [a.workspaceId]);
  await admin('INSERT INTO job_outbox (job_id, workspace_id) SELECT id, workspace_id FROM jobs');
  await new Promise((done) => setTimeout(done, 500));
  expect(await admin('SELECT status FROM jobs')).toEqual([{ status: 'queued' }]);
  await run(taken);
  await expect.poll(async () => (await admin('SELECT status FROM jobs'))[0]?.status, { timeout: 10_000 }).not.toBe('queued');
}
