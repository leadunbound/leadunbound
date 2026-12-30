import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashToken } from '@osp/auth';
import { urls } from './env.js';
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

const MATRIX: [string, string, unknown, number[]][] = [
  ['GET', '', undefined, [401, 404, 200, 200, 200]],
  ['GET', '/members', undefined, [401, 404, 200, 200, 200]],
  ['PATCH', '', { name: 'Renamed' }, [401, 404, 403, 200, 200]],
  ['GET', '/invitations', undefined, [401, 404, 403, 200, 200]],
  ['POST', '/invitations', { email: 'n@example.test', role: 'member' }, [401, 404, 403, 201, 201]],
  ['POST', '/invitations', { email: 'n@example.test', role: 'admin' }, [401, 404, 403, 403, 201]],
  ['POST', '/invitations', { email: 'n@example.test', role: 'owner', password: PASSWORD }, [401, 404, 403, 403, 201]],
  ['DELETE', '/invitations/{invite}', undefined, [401, 404, 403, 204, 204]],
  ['DELETE', '/invitations/{adminInvite}', undefined, [401, 404, 403, 403, 204]],
  ['DELETE', '/invitations/{ownerInvite}', undefined, [401, 404, 403, 403, 204]],
  ['PATCH', '/members/{target}', { role: 'admin' }, [401, 404, 403, 403, 200]],
  ['PATCH', '/members/{target}', { role: 'owner' }, [401, 404, 403, 403, 409]],
  ['DELETE', '/members/{target}', undefined, [401, 404, 403, 204, 204]],
  ['PATCH', '/members/{otherAdmin}', { role: 'member' }, [401, 404, 403, 403, 200]],
  ['DELETE', '/members/{otherAdmin}', undefined, [401, 404, 403, 403, 204]],
  ['PATCH', '/members/{owner}', { role: 'member' }, [401, 404, 403, 403, 409]],
  ['DELETE', '/members/{owner}', undefined, [401, 404, 403, 403, 409]],
  ['GET', '/ownership-offers', undefined, [401, 404, 200, 200, 200]],
  ['POST', '/ownership-offers', { userId: '{target}', password: PASSWORD }, [401, 404, 403, 403, 201]],
  ['DELETE', '/membership', undefined, [401, 404, 204, 204, 409]],
  ['DELETE', '', { confirmName: 'Tenant A' }, [401, 404, 403, 403, 409]],
  ['POST', '/jobs/demo', undefined, [401, 404, 201, 201, 201]],
];

describe('server-side authorization matrix', () => {
  it.each(MATRIX)('%s %s %j', async (method, path, body, expected) => {
    const other = await createTenantB(app);
    const member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
    const manager = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
    const otherAdmin = await addMember(app, a.owner, a.workspaceId, 'ad2@example.test', 'admin');
    const target = await addMember(app, a.owner, a.workspaceId, 't@example.test', 'member');
    const invite = async (email: string, role: string) =>
      (await a.owner.request('POST', `${ws()}/invitations`, { email, role, password: PASSWORD })).body.id as string;
    const url = ws() + path
      .replace('{invite}', await invite('p@example.test', 'member'))
      .replace('{adminInvite}', await invite('pa@example.test', 'admin'))
      .replace('{ownerInvite}', await invite('po@example.test', 'owner'))
      .replace('{target}', target.userId)
      .replace('{otherAdmin}', otherAdmin.userId)
      .replace('{owner}', a.userId);
    const payload = body && JSON.parse(JSON.stringify(body).replace('{target}', target.userId));
    const actors = [new Client(app.url), other.owner, member.client, manager.client, a.owner];
    // Denied actors run first, so an allowed change cannot mask a later result.
    for (const [index, actor] of actors.entries()) {
      if (index === 4 && expected[3]! < 300 && method === 'DELETE' && path !== '/membership') continue;
      expect((await actor.request(method, url, payload)).status, `actor ${index}`).toBe(expected[index]);
    }
  });

  it('allows the owner every delete the admin is allowed', async () => {
    const target = await addMember(app, a.owner, a.workspaceId, 't@example.test', 'member');
    const invitation = await a.owner.request('POST', `${ws()}/invitations`, { email: 'p@example.test', role: 'member' });
    expect((await a.owner.request('DELETE', `${ws()}/invitations/${invitation.body.id}`)).status).toBe(204);
    expect((await a.owner.request('DELETE', `${ws()}/members/${target.userId}`)).status).toBe(204);
  });

  it('exposes no authentication-library route that manages accounts or workspaces', async () => {
    for (const path of ['sign-up/email', 'delete-user', 'change-email', 'organization/delete', 'organization/remove-member', 'admin/remove-user', 'admin/set-role']) {
      const response = await a.owner.request('POST', `/api/auth/${path}`, {
        email: 'z@example.test', newEmail: 'z@example.test', password: PASSWORD, name: 'z',
      });
      expect(response.status, path).toBeGreaterThanOrEqual(400);
    }
    expect(await admin('SELECT 1 FROM users')).toHaveLength(1);
    expect(await admin('SELECT 1 FROM memberships')).toHaveLength(1);
  });
});

describe('authority that has been withdrawn', () => {
  const accept = (token: string) =>
    new Client(app.url).request('POST', '/api/v1/invitations/accept', { token, name: 'N', password: PASSWORD });

  const leave = () => `${ws()}/membership`;

  it.each([
    ['an owner who left', 'owner', 'owner', 'leave'],
    ['an owner who stepped down to admin', 'owner', 'owner', 'admin'],
    ['a removed admin', 'admin', 'member', 'remove'],
    ['an admin demoted to member', 'admin', 'member', 'member'],
  ] as const)('voids pending invitations from %s', async (_label, inviterRole, invitedRole, change) => {
    const inviter = await addMember(app, a.owner, a.workspaceId, 'i@example.test', inviterRole);
    const invitation = await inviter.client.request('POST', `${ws()}/invitations`, {
      email: 'back@example.test', role: invitedRole, ...(invitedRole === 'owner' ? { password: PASSWORD } : {}),
    });
    expect(invitation.status).toBe(201);
    const path = `${ws()}/members/${inviter.userId}`;
    const changed = change === 'leave'
      ? await inviter.client.request('DELETE', leave())
      : change === 'remove'
        ? await a.owner.request('DELETE', path)
        : await (inviterRole === 'owner' ? inviter.client : a.owner).request('PATCH', path, { role: change });
    expect(changed.status).toBeLessThan(300);
    expect((await accept(invitation.body.token)).status).toBe(403);
    expect(await admin("SELECT 1 FROM users WHERE email = 'back@example.test'")).toHaveLength(0);
  });

  it('does not revive an invitation when its sender is promoted again', async () => {
    const inviter = await addMember(app, a.owner, a.workspaceId, 'i@example.test', 'admin');
    const invitation = await inviter.client.request('POST', `${ws()}/invitations`, { email: 'back@example.test', role: 'member' });
    const path = `${ws()}/members/${inviter.userId}`;
    expect((await a.owner.request('PATCH', path, { role: 'member' })).status).toBe(200);
    expect((await a.owner.request('PATCH', path, { role: 'admin' })).status).toBe(200);
    expect((await accept(invitation.body.token)).status).toBe(403);
  });

  it('rejects an Admin invitation that an Admin sent under the earlier rules', async () => {
    const inviter = await addMember(app, a.owner, a.workspaceId, 'i@example.test', 'admin');
    const token = 'earlier-admin-invitation';
    await admin(
      `INSERT INTO invitations (id, workspace_id, email, role, token_hash, expires_at, created_by_id)
       VALUES (gen_random_uuid(), $1, 'back@example.test', 'admin', $2, now() + interval '1 day', $3)`,
      [a.workspaceId, hashToken(token), inviter.userId],
    );
    expect((await accept(token)).status).toBe(403);
  });

  it('cannot leave an owner with no workspace through concurrent deletion', async () => {
    for (let round = 0; round < 5; round++) {
      await reset();
      a = await setupOwner(app);
      const second = await a.owner.request('POST', '/api/v1/workspaces', { name: 'Second' });
      const results = await Promise.all([
        a.owner.request('DELETE', ws(), { confirmName: 'Tenant A', password: PASSWORD }),
        a.owner.request('DELETE', `/api/v1/workspaces/${second.body.id}`, { confirmName: 'Second', password: PASSWORD }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
      expect(await admin('SELECT 1 FROM workspace_deletions')).toHaveLength(1);
    }
  });
});

describe('reads serialized with membership changes (G13, R-05)', () => {
  it('makes a demo job or workspace read wait for a removal and then refuses it', async () => {
    const removed = await addMember(app, a.owner, a.workspaceId, 'reader@example.test', 'member');
    const job = await a.owner.request('POST', `/api/v1/workspaces/${a.workspaceId}/jobs/demo`, {}, { 'idempotency-key': crypto.randomUUID() });
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await holder.query('DELETE FROM memberships WHERE user_id = $1', [removed.userId]);
      let settled = 0;
      const reads = [`/jobs/${job.body.id}`, ''].map((suffix) =>
        removed.client.request('GET', `/api/v1/workspaces/${a.workspaceId}${suffix}`).finally(() => (settled += 1)));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(0);
      await holder.query('COMMIT');
      for (const response of await Promise.all(reads)) expect(response.status).toBe(404);
    } finally {
      await holder.end();
    }
  });
});
