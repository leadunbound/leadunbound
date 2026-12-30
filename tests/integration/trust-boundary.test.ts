import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Awaited<ReturnType<typeof addMember>>;

beforeAll(async () => { app = await startApp(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
});
afterAll(async () => { await app.close(); });

const own = () => `/api/v1/workspaces/${a.workspaceId}/members/${member.userId}`;
const role = async () => (await admin<{ role: string }>('SELECT role FROM memberships WHERE user_id = $1', [member.userId]))[0]!.role;
const insert = () =>
  `INSERT INTO ai_providers (id, workspace_id, kind, display_name) VALUES (gen_random_uuid(), '${a.workspaceId}', 'ollama', 'x')`;
const providers = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM ai_providers'))[0]!.n;

async function inContext(fn: (client: pg.Client) => Promise<void>) {
  const client = new pg.Client({ connectionString: urls.app });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [a.workspaceId, member.userId]);
    await fn(client);
  } finally {
    await client.end();
  }
}

describe('identity and authorization over HTTP', () => {
  const claimed = () => ({ 'x-user-id': a.userId, 'x-workspace-id': a.workspaceId, 'x-role': 'owner' });

  it('takes the user from the session, whatever the request claims', async () => {
    const me = await member.client.request('GET', `/api/v1/me?userId=${a.userId}`, undefined, claimed());
    expect(me.body.user.id).toBe(member.userId);
    expect((await member.client.request('PATCH', own(), { role: 'admin' }, claimed())).status).toBe(403);
    expect((await member.client.request('PATCH', own(), { role: 'admin', userId: a.userId })).status).toBe(422);
    expect(await role()).toBe('member');
  });

  it('gives no access to a workspace the session does not belong to', async () => {
    const other = `/api/v1/workspaces/${b.workspaceId}`;
    expect((await member.client.request('GET', other, undefined, { 'x-workspace-id': a.workspaceId })).status).toBe(404);
    expect((await member.client.request('PATCH', other, { name: 'taken' })).status).toBe(404);
  });

  it('refuses a member every route to a higher role', async () => {
    for (const next of ['admin', 'owner']) {
      expect((await member.client.request('PATCH', own(), { role: next })).status, next).toBe(403);
      expect((await member.client.request('POST', `/api/v1/workspaces/${a.workspaceId}/invitations`, { email: 'x@example.test', role: next })).status, next).toBe(403);
    }
    expect((await member.client.request('POST', `/api/v1/workspaces/${a.workspaceId}/ownership-offers`, { userId: member.userId, password: 'correct-horse-battery-staple' })).status).toBe(403);
    expect(await role()).toBe('member');
  });
});

describe('the API database role is trusted: a documented limitation (R-27)', () => {
  it('lets direct SQL raise its own role, write and restore it', async () => {
    await inContext(async (client) => {
      await client.query("UPDATE memberships SET role = 'admin' WHERE user_id = app_user_id()");
      await client.query(insert());
      await client.query("UPDATE memberships SET role = 'member' WHERE user_id = app_user_id()");
      await client.query('COMMIT');
    });
    expect([await providers(), await role()]).toEqual([1, 'member']);
  });

  it('lets direct SQL name another person as the current user', async () => {
    await inContext(async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [a.userId]);
      await client.query(insert());
      await client.query('COMMIT');
    });
    expect(await providers()).toBe(1);
  });
});

describe('the workspace deletion guard', () => {
  it('cannot be shadowed by a temporary table', async () => {
    await inContext(async (client) => {
      // Claims that a stranger is an owner, where an unqualified name could find it first.
      await client.query('CREATE TEMP TABLE memberships (workspace_id uuid, user_id text, role text)');
      await client.query(`INSERT INTO pg_temp.memberships VALUES ('${a.workspaceId}', 'stranger', 'owner')`);
      await client.query("SELECT set_config('app.user_id', 'stranger', true)");
      await expect(client.query(
        `INSERT INTO public.workspace_deletions (workspace_id, requested_by, purge_after) VALUES ('${a.workspaceId}', 'stranger', now())`,
      )).rejects.toThrow(/only an owner/);
      await client.query('ROLLBACK');
    });
  });
});
