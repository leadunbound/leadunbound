/**
 * DEMO synthetic SF-02C: a workspace is deleted only after seven days, with a second Owner's approval when there is
 * one, and is read only until then.
 */
import { startWorker } from '@osp/worker';
import { purgeWorkspace } from '@osp/database/purge-workspace';
import { ledger, reconcile } from '@osp/database/restore';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls, valkeyUrl } from './env.js';
import { Client, PASSWORD, addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});

const ws = (id: string) => `/api/v1/workspaces/${id}`;
const second = async (owner: Client = a.owner) =>
  (await owner.request('POST', '/api/v1/workspaces', { name: 'Doomed' })).body.id as string;
const request = (by: Client, id: string, over: object = {}) =>
  by.request('DELETE', ws(id), { confirmName: 'Doomed', password: PASSWORD, ...over });
const approve = (by: Client, id: string) => by.request('POST', `${ws(id)}/deletion/approve`, { password: PASSWORD });
const cancel = (by: Client, id: string) => by.request('POST', `${ws(id)}/deletion/cancel`);
const exists = async (id: string) => (await admin('SELECT 1 FROM workspaces WHERE id = $1', [id])).length === 1;
const pending = async (id: string) => (await admin('SELECT 1 FROM workspace_deletions WHERE workspace_id = $1', [id])).length === 1;
/** Seven days later, as far as the database can tell. */
const due = (id: string) => admin("UPDATE workspace_deletions SET purge_after = now() - interval '1 second' WHERE workspace_id = $1", [id]);
const audit = async (id: string) =>
  (await admin<{ action: string }>('SELECT action FROM deletion_audit WHERE workspace_id = $1 ORDER BY created_at, action', [id])).map((r) => r.action);

async function purge(): Promise<void> {
  worker ??= await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'deletion-test', aiQueueName: 'deletion-test-ai', pollMs: 60_000 });
  await worker.purge();
}

async function sharedWorkspace() {
  const id = await second();
  const other = await addMember(app, a.owner, id, 'co@example.test', 'owner');
  return { id, other };
}

describe('requesting', () => {
  it('schedules the deletion seven days ahead and keeps the workspace', async () => {
    const id = await second();
    const answer = await request(a.owner, id);
    expect(answer.status).toBe(202);
    expect(answer.body).toMatchObject({ status: 'pending', approvalRequired: false });
    const days = (Date.parse(answer.body.purgeAfter) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
    await purge();
    expect(await exists(id)).toBe(true);
    expect((await a.owner.request('GET', ws(id))).body.deletion).toMatchObject({ approved: false, approvalRequired: false });
  });

  it('needs the password, the name, an Owner and a workspace to spare', async () => {
    const id = await second();
    const manager = await addMember(app, a.owner, id, 'ad@example.test', 'admin');
    expect((await a.owner.request('DELETE', ws(id), { confirmName: 'Doomed' })).status).toBe(422);
    expect((await request(a.owner, id, { password: 'wrong-wrong-wrong' })).body.error.code).toBe('password_incorrect');
    expect((await request(a.owner, id, { confirmName: 'wrong' })).status).toBe(422);
    expect((await request(manager.client, id)).status).toBe(403);
    expect(await pending(id)).toBe(false);
    expect((await request(a.owner, id)).status).toBe(202);
    expect((await request(a.owner, id)).body.error.code).toBe('deletion_pending');
    // The only other one would leave the requester with nothing once both are purged.
    const last = await a.owner.request('DELETE', ws(a.workspaceId), { confirmName: 'Tenant A', password: PASSWORD });
    expect(last.body.error.code).toBe('last_workspace');
  });

  it('is purged when due, and the record of it survives', async () => {
    const id = await second();
    await request(a.owner, id);
    await due(id);
    await purge();
    expect(await exists(id)).toBe(false);
    expect(await audit(id)).toEqual(['requested', 'purged']);
    expect(await exists(a.workspaceId)).toBe(true);
  });

  it('limits how often a password can be tried', async () => {
    const id = await second();
    const codes = [];
    for (let attempt = 0; attempt < 7; attempt += 1) codes.push((await request(a.owner, id, { password: 'wrong-wrong-wrong' })).body.error.code);
    expect(codes.slice(0, 5)).toEqual(Array(5).fill('password_incorrect'));
    expect(codes.slice(5)).toEqual(['rate_limited', 'rate_limited']);
    expect(await pending(id)).toBe(false);
  });
});

describe('with a second Owner', () => {
  it('is purged only once a different Owner has approved', async () => {
    const { id, other } = await sharedWorkspace();
    expect((await request(a.owner, id)).body.approvalRequired).toBe(true);
    expect((await approve(a.owner, id)).body.error.code).toBe('own_request');
    expect((await approve(other.client, id)).status).toBe(200);
    await due(id);
    await purge();
    expect(await exists(id)).toBe(false);
    expect(await audit(id)).toEqual(['requested', 'approved', 'purged']);
  });

  it('lapses without approval', async () => {
    const { id } = await sharedWorkspace();
    await request(a.owner, id);
    await due(id);
    await purge();
    expect([await exists(id), await pending(id)]).toEqual([true, false]);
    expect(await audit(id)).toEqual(['requested', 'lapsed']);
  });

  it.each(['requester', 'approver'])('lapses when the %s is no longer an Owner', async (who) => {
    const { id, other } = await sharedWorkspace();
    await addMember(app, a.owner, id, 'third@example.test', 'owner');
    await request(a.owner, id);
    await approve(other.client, id);
    const userId = who === 'approver' ? other.userId : (await a.owner.request('GET', '/api/v1/me')).body.user.id;
    await admin("UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2", [id, userId]);
    await due(id);
    await purge();
    expect([await exists(id), await pending(id)]).toEqual([true, false]);
  });

  it('asks for approval when a second Owner arrives after the request', async () => {
    const id = await second();
    const other = await addMember(app, a.owner, id, 'm@example.test', 'member');
    await request(a.owner, id);
    await admin("UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2", [id, other.userId]);
    await due(id);
    await purge();
    expect([await exists(id), await pending(id)]).toEqual([true, false]);
  });

  it('can be cancelled by any Owner, and by nobody else', async () => {
    const { id, other } = await sharedWorkspace();
    const member = await addMember(app, a.owner, id, 'm@example.test', 'member');
    await request(a.owner, id);
    expect((await cancel(member.client, id)).status).toBe(403);
    expect((await cancel(other.client, id)).status).toBe(200);
    expect(await pending(id)).toBe(false);
    await purge();
    expect(await exists(id)).toBe(true);
    expect(await audit(id)).toEqual(['requested', 'cancelled']);
  });

  it('cannot be touched from another workspace', async () => {
    const id = await second();
    const b = await createTenantB(app);
    await request(a.owner, id);
    expect((await approve(b.owner, id)).status).toBe(404);
    expect((await cancel(b.owner, id)).status).toBe(404);
    expect((await request(b.owner, id)).status).toBe(404);
    expect(await pending(id)).toBe(true);
  });
});

describe('while pending', () => {
  it('is read only, but lets people leave, revoke and protect addresses', async () => {
    const id = await second();
    const member = await addMember(app, a.owner, id, 'm@example.test', 'member');
    const invitee = await a.owner.request('POST', `${ws(id)}/invitations`, { email: 'later@example.test', role: 'member' });
    await request(a.owner, id);
    for (const [method, path, body] of [
      ['PATCH', ws(id), { name: 'New' }],
      ['POST', `${ws(id)}/invitations`, { email: 'x@example.test', role: 'member' }],
      ['POST', `${ws(id)}/jobs/demo`, { idempotencyKey: 'k1' }],
      ['PATCH', `${ws(id).toUpperCase().replace('/API/V1/WORKSPACES', '/api/v1/workspaces')}`, { name: 'New' }],
    ] as const) {
      const answer = await a.owner.request(method, path, body);
      expect([answer.status, answer.body.error?.code], `${method} ${path}`).toEqual([409, 'deletion_pending']);
    }
    const joined = await new Client(app.url).request('POST', '/api/v1/invitations/accept', {
      token: invitee.body.token,
      name: 'Later', password: PASSWORD,
    });
    expect([joined.status, joined.body.error?.code]).toEqual([409, 'deletion_pending']);
    expect((await a.owner.request('GET', ws(id))).status).toBe(200);
    expect((await a.owner.request('POST', `${ws(id)}/suppressions`, { kind: 'email', value: 'stop@example.test' })).status).toBe(201);
    expect((await member.client.request('DELETE', `${ws(id)}/membership`)).status).toBe(204);
    // An outsider learns nothing.
    const b = await createTenantB(app);
    expect((await b.owner.request('PATCH', ws(id), { name: 'New' })).status).toBe(404);
    expect((await new Client(app.url).request('PATCH', ws(id), { name: 'New' })).status).toBe(401);
  });

  it('stops what would act by itself: campaigns, agents, queued tasks and jobs', async () => {
    const id = await second();
    await admin("INSERT INTO agents (id, workspace_id, name, status, next_run_at) VALUES (gen_random_uuid(), $1, 'DEMO', 'running', now())", [id]);
    const userId = (await a.owner.request('GET', '/api/v1/me')).body.user.id;
    const [job] = await admin<{ id: string }>(
      "INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, updated_at) VALUES (gen_random_uuid(), $1, 'demo.count', 'held', $2, now()) RETURNING id",
      [id, userId],
    );
    await request(a.owner, id);
    expect(await admin('SELECT status FROM agents WHERE workspace_id = $1', [id])).toEqual([{ status: 'paused' }]);
    await purge();
    await worker!.process({ jobId: job!.id, workspaceId: id }, true);
    expect(await admin('SELECT status, error FROM jobs WHERE id = $1', [job!.id])).toEqual([{ status: 'failed', error: 'The workspace is being deleted' }]);
  });
});

describe('the database itself', () => {
  async function asRole(url: string, userId: string, workspaceId: string, sql: string, params: unknown[] = []) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [userId, workspaceId]);
      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return result;
    } finally {
      await client.end();
    }
  }

  it('gives no runtime role a way to delete a workspace or to shorten the wait', async () => {
    const { id, other } = await sharedWorkspace();
    const requester = (await a.owner.request('GET', '/api/v1/me')).body.user.id as string;
    for (const url of [urls.app, urls.worker]) {
      await expect(asRole(url, requester, id, 'DELETE FROM workspaces WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    }
    await expect(asRole(urls.app, requester, id, 'SELECT workspace_purge_due(10)')).rejects.toThrow(/permission denied/);
    // What is written for the request is decided by the database.
    await asRole(urls.app, requester, id,
      "INSERT INTO workspace_deletions (workspace_id, requested_by, approved_by, purge_after) VALUES ($1, $2, $3, now())",
      [id, requester, other.userId]);
    const [row] = await admin<{ approved_by: string | null; early: boolean }>(
      "SELECT approved_by, purge_after < now() + interval '6 days 23 hours' AS early FROM workspace_deletions WHERE workspace_id = $1", [id]);
    expect(row).toEqual({ approved_by: null, early: false });
    await expect(asRole(urls.app, requester, id, 'UPDATE workspace_deletions SET approved_by = $2 WHERE workspace_id = $1', [id, requester]))
      .rejects.toThrow(/another owner/);
    await expect(asRole(urls.app, requester, id, 'UPDATE workspace_deletions SET approved_by = $2 WHERE workspace_id = $1', [id, other.userId]))
      .rejects.toThrow(/another owner/);
    await expect(asRole(urls.app, requester, id, 'UPDATE workspace_deletions SET purge_after = now() WHERE workspace_id = $1', [id]))
      .rejects.toThrow(/permission denied/);
    await expect(asRole(urls.app, requester, id, 'DELETE FROM deletion_audit')).rejects.toThrow(/permission denied/);
  });
});

describe('the database, across workspaces', () => {
  it("shows and changes nothing of another workspace's request", async () => {
    const id = await second();
    const b = await createTenantB(app);
    await request(a.owner, id);
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      await client.query('BEGIN');
      // B's Owner, in B's own context.
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [b.userId, b.workspaceId]);
      expect((await client.query('SELECT * FROM workspace_deletions')).rows).toEqual([]);
      expect((await client.query('UPDATE workspace_deletions SET approved_by = $2 WHERE workspace_id = $1', [id, b.userId])).rowCount).toBe(0);
      expect((await client.query('DELETE FROM workspace_deletions WHERE workspace_id = $1', [id])).rowCount).toBe(0);
      await expect(client.query('SELECT * FROM deletion_audit')).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK');
      // Nor can B's context write a request for A's workspace.
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [b.userId, b.workspaceId]);
      await expect(client.query('INSERT INTO workspace_deletions (workspace_id, requested_by, purge_after) VALUES ($1, $2, now())', [a.workspaceId, b.userId]))
        .rejects.toThrow(/only an owner|row-level security/);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    expect(await pending(id)).toBe(true);
  });
});

describe('the operator', () => {
  const operator = { operator: 'ops', reason: 'DEMO erasure request' };

  it('purges at once, after seeing what would go, and leaves a record', async () => {
    const id = await second();
    const seen = await purgeWorkspace(urls.migrator, { workspaceId: id, ...operator });
    expect(seen).toMatchObject({ applied: false, workspaceName: 'Doomed' });
    expect(await exists(id)).toBe(true);
    await expect(purgeWorkspace(urls.migrator, { workspaceId: id, ...operator, confirm: 'wrong' })).rejects.toThrow();
    expect((await purgeWorkspace(urls.migrator, { workspaceId: id, ...operator, confirm: 'Doomed' })).applied).toBe(true);
    expect(await exists(id)).toBe(false);
    expect(await audit(id)).toEqual(['operator_purged']);
    await expect(purgeWorkspace(urls.app, { workspaceId: a.workspaceId, ...operator })).rejects.toThrow(/migration connection/);
  });

  it('a restore drops pending requests, which may since have been cancelled', async () => {
    const id = await second();
    await request(a.owner, id);
    const taken = JSON.parse(JSON.stringify(await ledger(urls.migrator)));
    await reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'restore test', confirm: true, acceptLostAfter: taken.takenAt });
    expect([await exists(id), await pending(id)]).toEqual([true, false]);
  });
});
