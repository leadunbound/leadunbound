import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let worker: Awaited<ReturnType<typeof startWorker>>;

beforeAll(async () => {
  app = await startApp();
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `test-${process.pid}-${Date.now()}`, pollMs: 50 });
});
afterAll(async () => {
  await worker.queue.obliterate({ force: true });
  await worker.close();
  await app.close();
});

const start = async (t: Tenant, key?: string) =>
  (await t.owner.request('POST', `/api/v1/workspaces/${t.workspaceId}/jobs/demo`, undefined, key ? { 'idempotency-key': key } : {})).body;

async function finished(t: Tenant, id: string) {
  for (let i = 0; i < 100; i++) {
    const { body } = await t.owner.request('GET', `/api/v1/workspaces/${t.workspaceId}/jobs/${id}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('job did not finish');
}

describe('demo job', () => {
  it('runs through outbox, queue and worker within its own tenant', async () => {
    const jobA = await start(a);
    const jobB = await start(b);
    expect((await finished(a, jobA.id)).result).toEqual({ demo: true, memberCount: 2 });
    expect((await finished(b, jobB.id)).result).toEqual({ demo: true, memberCount: 1 });
    expect(await admin('SELECT 1 FROM job_outbox')).toHaveLength(0);
  });

  it('creates one job per idempotency key, per workspace', async () => {
    const results = await Promise.all([start(a, 'same'), start(a, 'same'), start(a, 'same')]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect((await start(b, 'same')).id).not.toBe(results[0].id);
  });

  it('ignores a redelivered completed job', async () => {
    const job = await start(a);
    await finished(a, job.id);
    await worker.process({ jobId: job.id, workspaceId: a.workspaceId }, false);
    expect(await admin('SELECT attempts FROM jobs WHERE id = $1', [job.id])).toEqual([{ attempts: 1 }]);
  });

  it('does nothing when the queue message names the wrong workspace', async () => {
    const id = crypto.randomUUID();
    await admin(
      `INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, updated_at)
       VALUES ($1, $2, 'demo.count-members', $3, 'test', now())`,
      [id, b.workspaceId, id],
    );
    await worker.process({ jobId: id, workspaceId: a.workspaceId }, true);
    expect(await admin('SELECT status, attempts FROM jobs WHERE id = $1', [id])).toEqual([{ status: 'queued', attempts: 0 }]);
    await expect(worker.process({ jobId: id }, true)).rejects.toThrow();
  });

  it('records failure only after the last attempt', async () => {
    const id = crypto.randomUUID();
    await admin(
      `INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, updated_at)
       VALUES ($1, $2, 'unknown.type', $3, 'test', now())`,
      [id, a.workspaceId, id],
    );
    const message = { jobId: id, workspaceId: a.workspaceId };
    await expect(worker.process(message, false)).rejects.toThrow();
    expect(await admin('SELECT status FROM jobs WHERE id = $1', [id])).toEqual([{ status: 'queued' }]);
    await expect(worker.process(message, true)).rejects.toThrow();
    expect(await admin('SELECT status FROM jobs WHERE id = $1', [id])).toEqual([{ status: 'failed' }]);
    const seen = await a.owner.request('GET', `/api/v1/workspaces/${a.workspaceId}/jobs/${id}`);
    expect(seen.body).toEqual({ id, status: 'failed', result: null, error: 'Job handler failed', demo: true });
  });
});
