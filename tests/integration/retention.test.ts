/** R-40: the approved periods (CR-004 3.1, O9) for audit, job and run records. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { admin, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
});

async function purge(batch = 100) {
  const client = new pg.Client({ connectionString: urls.worker });
  await client.connect();
  try {
    return (await client.query<{ n: number }>('SELECT records_purge_expired($1) AS n', [batch])).rows[0]!.n;
  } finally {
    await client.end();
  }
}
const ids = async (table: string, column = 'id') => (await admin<{ id: string }>(`SELECT ${column} AS id FROM ${table} ORDER BY 1`)).map((row) => row.id);
const ago = (interval: string) => `now() - interval '${interval}'`;

describe('record expiry', () => {
  it('removes audit records after 24 months and no sooner', async () => {
    await admin('DELETE FROM audit_logs');
    for (const [id, age] of [['1', '25 months'], ['2', '23 months']]) {
      await admin(`INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id, created_at) VALUES ('${id!.repeat(8)}-0000-4000-8000-000000000000', $1, 'demo', 'demo', 'demo', ${ago(age!)})`, [a.workspaceId]);
      await admin(`INSERT INTO operator_audit (id, operator, action, workspace_id, user_id, reason, created_at) VALUES ('${id!.repeat(8)}-0000-4000-8000-000000000000', 'demo', 'demo', $1, 'demo', 'demo', ${ago(age!)})`, [a.workspaceId]);
    }
    expect(await purge()).toBe(2);
    expect(await ids('audit_logs')).toEqual(['22222222-0000-4000-8000-000000000000']);
    expect(await ids('operator_audit')).toEqual(['22222222-0000-4000-8000-000000000000']);
  });

  it('removes finished jobs and runs after 90 days, and never unfinished ones', async () => {
    const agent = (await a.owner.request('POST', `/api/v1/workspaces/${a.workspaceId}/agents`, { name: 'DEMO' })).body.id as string;
    const uuid = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
    for (const [n, status, age] of [[1, 'succeeded', '91 days'], [2, 'failed', '89 days'], [3, 'queued', '200 days']] as const) {
      await admin(`INSERT INTO agent_runs (id, workspace_id, agent_id, trigger, status, created_at, finished_at) VALUES ($1, $2, $3, 'manual', $4, ${ago(age)}, ${status === 'queued' ? 'NULL' : ago(age)})`, [uuid(n), a.workspaceId, agent, status]);
      await admin(`INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, created_by_id, created_at, updated_at) VALUES ($1::uuid, $2, 'demo', $3::text::"JobStatus", $1::text, $4, ${ago(age)}, ${ago(age)})`, [uuid(n + 3), a.workspaceId, status, a.userId]);
    }
    expect(await purge()).toBe(2);
    expect(await ids('agent_runs')).toEqual([uuid(2), uuid(3)]);
    expect(await ids('jobs')).toEqual([uuid(5), uuid(6)]);
    expect(await purge()).toBe(0);
  });

  it('is the worker’s to run, in bounded batches', async () => {
    await expect(admin(`SELECT has_function_privilege('osp_app', 'records_purge_expired(integer)', 'EXECUTE') AS can`)).resolves.toEqual([{ can: false }]);
    for (let n = 1; n <= 3; n++) {
      await admin(`INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id, created_at) VALUES (gen_random_uuid(), $1, 'demo', 'demo', 'demo', ${ago('3 years')})`, [a.workspaceId]);
    }
    expect([await purge(2), await purge(2)]).toEqual([2, 1]);
  });
});
