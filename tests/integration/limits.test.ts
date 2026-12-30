/** G12: database work is bounded, a timeout is retryable, and one account cannot starve the others. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '@osp/database';
import { urls } from './env.js';
import { createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
});

/** Holds A's workspace row, as a stuck change would, so that every request needing it waits. */
async function holding<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: urls.admin });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId]);
    return await work();
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
}
const read = (tenant: Tenant) => tenant.owner.request('GET', `/api/v1/workspaces/${tenant.workspaceId}/lists`);

describe('operational limits', () => {
  it('answers a request that waited too long for a lock as retryable', async () => {
    const answer = await holding(a.workspaceId, () => read(a));
    expect([answer.status, answer.body.error.code, answer.headers.get('retry-after')]).toEqual([503, 'busy', '2']);
  }, 30_000);

  it('lets another account through while one account fills its share with waiting requests', async () => {
    await holding(a.workspaceId, async () => {
      const stuck = Array.from({ length: 30 }, () => read(a));
      await new Promise((done) => setTimeout(done, 500));
      const started = Date.now();
      expect((await read(b)).status).toBe(200);
      expect(Date.now() - started).toBeLessThan(3000);
      const answers = await Promise.all(stuck);
      expect(answers.every((one) => one.status === 503 || one.status === 429)).toBe(true);
    });
    // Nothing is left held: the account works again.
    expect((await read(a)).status).toBe(200);
  }, 60_000);

  it('ends a statement that runs too long, and a transaction left idle', async () => {
    const db = createClient(urls.app, { statementTimeoutMs: 500 });
    try {
      await expect(db.$queryRaw`SELECT pg_sleep(3)`).rejects.toThrow(/statement timeout|57014/);
      expect(await db.$queryRaw`SELECT current_setting('idle_in_transaction_session_timeout') AS idle`).toEqual([{ idle: '30s' }]);
    } finally {
      await db.$disconnect();
    }
  });

  it('stops waiting for a free connection', async () => {
    const db = createClient(urls.app, { max: 1, acquireTimeoutMs: 500 });
    try {
      const busy = db.$queryRaw`SELECT pg_sleep(2)`.catch((error: unknown) => error);
      const first = busy.then((value) => value);
      await new Promise((done) => setTimeout(done, 100));
      const started = Date.now();
      await expect(db.$queryRaw`SELECT 1`).rejects.toThrow(/timeout/i);
      expect(Date.now() - started).toBeLessThan(1500);
      await first;
    } finally {
      await db.$disconnect();
    }
  });
});
