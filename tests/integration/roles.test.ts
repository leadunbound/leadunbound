import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, PASSWORD, addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
});

const ws = () => `/api/v1/workspaces/${a.workspaceId}`;

describe('authorization', () => {
  it('limits members to reading and the demo job', async () => {
    const { client, userId } = await addMember(app, a.owner, a.workspaceId, 'member@example.test', 'member');
    expect((await client.request('GET', ws())).status).toBe(200);
    expect((await client.request('POST', `${ws()}/jobs/demo`)).status).toBe(201);
    expect((await client.request('PATCH', ws(), { name: 'x' })).status).toBe(403);
    expect((await client.request('DELETE', ws(), { confirmName: 'Tenant A' })).status).toBe(403);
    expect((await client.request('GET', `${ws()}/invitations`)).status).toBe(403);
    expect((await client.request('POST', `${ws()}/invitations`, { email: 'x@example.test', role: 'member' })).status).toBe(403);
    expect((await client.request('PATCH', `${ws()}/members/${userId}`, { role: 'admin' })).status).toBe(403);
    expect((await client.request('DELETE', `${ws()}/members/${a.userId}`)).status).toBe(403);
    expect((await client.request('POST', '/api/v1/workspaces', { name: 'mine' })).status).toBe(403);
  });

  it('keeps ownership operations away from admins', async () => {
    const { client, userId } = await addMember(app, a.owner, a.workspaceId, 'admin@example.test', 'admin');
    expect((await client.request('PATCH', ws(), { name: 'Renamed' })).status).toBe(200);
    expect((await client.request('POST', `${ws()}/invitations`, { email: 'o@example.test', role: 'owner' })).status).toBe(403);
    expect((await client.request('PATCH', `${ws()}/members/${userId}`, { role: 'owner' })).status).toBe(403);
    expect((await client.request('PATCH', `${ws()}/members/${a.userId}`, { role: 'member' })).status).toBe(403);
    expect((await client.request('DELETE', `${ws()}/members/${a.userId}`)).status).toBe(403);
    expect((await client.request('DELETE', ws(), { confirmName: 'Renamed' })).status).toBe(403);
  });

  it('always keeps one owner, including when both step down at once', async () => {
    expect((await a.owner.request('PATCH', `${ws()}/members/${a.userId}`, { role: 'admin' })).status).toBe(409);
    expect((await a.owner.request('DELETE', `${ws()}/members/${a.userId}`)).status).toBe(409);
    const second = await addMember(app, a.owner, a.workspaceId, 'o2@example.test', 'owner');
    const results = await Promise.all([
      a.owner.request('PATCH', `${ws()}/members/${a.userId}`, { role: 'member' }),
      second.client.request('PATCH', `${ws()}/members/${second.userId}`, { role: 'member' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await admin("SELECT 1 FROM memberships WHERE workspace_id = $1 AND role = 'owner'", [a.workspaceId])).toHaveLength(1);
  });

  it('removes access immediately when a member is removed', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
    expect((await a.owner.request('DELETE', `${ws()}/members/${member.userId}`)).status).toBe(204);
    expect((await member.client.request('GET', ws())).status).toBe(404);
  });

  it('lets the owner delete the workspace with confirmation', async () => {
    expect((await a.owner.request('DELETE', ws(), { confirmName: 'wrong' })).status).toBe(422);
    expect((await a.owner.request('POST', '/api/v1/workspaces', { name: 'Second' })).status).toBe(201);
    expect((await a.owner.request('DELETE', ws(), { confirmName: 'Tenant A', password: PASSWORD })).status).toBe(202);
    // Nothing goes yet: the worker purges it when the seven days are over.
    expect(await admin('SELECT 1 FROM memberships WHERE workspace_id = $1', [a.workspaceId])).toHaveLength(1);
  });

  it('refuses to delete the only workspace an owner has', async () => {
    const response = await a.owner.request('DELETE', ws(), { confirmName: 'Tenant A' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('last_workspace');
  });
});

describe('invitations', () => {
  const invite = async (email = 'new@example.test') =>
    (await a.owner.request('POST', `${ws()}/invitations`, { email, role: 'member' })).body as { id: string; token: string };
  const accept = (token: string, client = new Client(app.url)) =>
    client.request('POST', '/api/v1/invitations/accept', { token, name: 'New', password: PASSWORD });

  it('works once and stores only a hash', async () => {
    const { token } = await invite();
    const [row] = await admin<{ token_hash: string }>('SELECT token_hash FROM invitations');
    expect(row?.token_hash).not.toBe(token);
    expect((await accept(token)).status).toBe(201);
    expect((await accept(token)).status).toBe(403);
  });

  it('accepts only once when raced', async () => {
    const { token } = await invite();
    const results = await Promise.all([accept(token), accept(token), accept(token)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await admin('SELECT 1 FROM users')).toHaveLength(2);
  });

  it('rejects unknown, expired, revoked and replaced tokens', async () => {
    expect((await accept('unknown-token')).status).toBe(403);
    const expired = await invite('e@example.test');
    await admin("UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
    expect((await accept(expired.token)).status).toBe(403);
    const revoked = await invite('r@example.test');
    expect((await a.owner.request('DELETE', `${ws()}/invitations/${revoked.id}`)).status).toBe(204);
    expect((await accept(revoked.token)).status).toBe(403);
    const first = await invite('p@example.test');
    await invite('p@example.test');
    expect((await accept(first.token)).status).toBe(403);
  });

  it('does not let a link alone take over an existing account', async () => {
    const b = await createTenantB(app);
    const { token } = await invite(b.email);
    expect((await accept(token)).status).toBe(409);
    const [wrong] = [await accept(token, a.owner)];
    expect(wrong?.status).toBe(409);
    expect((await accept(token, b.owner)).status).toBe(201);
    expect((await b.owner.request('GET', ws())).body.role).toBe('member');
  });
});
