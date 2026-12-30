import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient, setContext, withContext, type PrismaClient, type Tx } from '@osp/database';
import { parseRecoveryArgs, printable, recoverOwner, type RecoveryRequest } from '@osp/database/recover-owner';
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

const ws = (id = a.workspaceId) => `/api/v1/workspaces/${id}`;
const add = (email: string, role: 'owner' | 'admin' | 'member') => addMember(app, a.owner, a.workspaceId, email, role);
const offer = (by: Client, userId: string, password = PASSWORD) =>
  by.request('POST', `${ws()}/ownership-offers`, { userId, password });
const roleOf = async (userId: string, workspaceId = a.workspaceId) =>
  (await admin<{ role: string }>('SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2', [workspaceId, userId]))[0]?.role;
const owners = async () =>
  (await admin("SELECT 1 FROM memberships WHERE workspace_id = $1 AND role = 'owner'", [a.workspaceId])).length;

describe('email visibility', () => {
  it('gives members no address but their own, on any route', async () => {
    const member = await add('m@example.test', 'member');
    const adminUser = await add('ad@example.test', 'admin');
    await a.owner.request('POST', `${ws()}/invitations`, { email: 'pending@example.test', role: 'member' });
    await offer(a.owner, member.userId);
    const list = await member.client.request('GET', `${ws()}/members`);
    expect(list.body.items.filter((m: object) => 'email' in m)).toEqual([expect.objectContaining({ email: 'm@example.test' })]);

    const paths = ['/api/v1/me', '/api/v1/workspaces', ws(), `${ws()}/members`, `${ws()}/invitations`, `${ws()}/ownership-offers`];
    for (const path of paths) {
      const body = JSON.stringify((await member.client.request('GET', path)).body);
      for (const other of [a.email, 'pending@example.test']) expect(body, path).not.toContain(other);
    }
    for (const client of [a.owner, adminUser.client]) {
      const seen = await client.request('GET', `${ws()}/members`);
      expect(seen.body.items.map((m: { email: string }) => m.email).sort()).toEqual([
        'ad@example.test', 'm@example.test', a.email,
      ]);
    }
  });

  it('shows no address of another workspace', async () => {
    const b = await createTenantB(app);
    const member = await add('m@example.test', 'member');
    for (const client of [member.client, a.owner]) {
      expect((await client.request('GET', `${ws(b.workspaceId)}/members`)).status).toBe(404);
      expect(JSON.stringify((await client.request('GET', `${ws()}/members`)).body)).not.toContain(b.email);
    }
  });

  it('shows an Admin only Member invitations, and does not let them replace a higher one', async () => {
    const adminUser = await add('ad@example.test', 'admin');
    for (const [email, role] of [['o@example.test', 'owner'], ['a2@example.test', 'admin'], ['m2@example.test', 'member']]) {
      expect((await a.owner.request('POST', `${ws()}/invitations`, { email, role, password: PASSWORD })).status).toBe(201);
    }
    const seen = await adminUser.client.request('GET', `${ws()}/invitations`);
    expect(seen.body.items.map((i: { email: string }) => i.email)).toEqual(['m2@example.test']);
    for (const email of ['o@example.test', 'a2@example.test']) {
      const replaced = await adminUser.client.request('POST', `${ws()}/invitations`, { email, role: 'member' });
      expect(replaced.body.error.code).toBe('invitation_pending');
    }
    expect(await admin('SELECT 1 FROM invitations WHERE revoked_at IS NOT NULL')).toHaveLength(0);
  });
});

describe('ownership offers', () => {
  it('transfers ownership only when the recipient accepts, after which the offerer may step down', async () => {
    const member = await add('m@example.test', 'member');
    const sent = await offer(a.owner, member.userId);
    expect(sent.status).toBe(201);
    expect(await roleOf(member.userId)).toBe('member');
    const mine = await member.client.request('GET', `${ws()}/ownership-offers`);
    expect(mine.body.items).toEqual([expect.objectContaining({ id: sent.body.id, offeredBy: 'Owner A' })]);
    expect((await member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(200);
    expect(await roleOf(member.userId)).toBe('owner');
    expect((await member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
    expect((await a.owner.request('PATCH', `${ws()}/members/${a.userId}`, { role: 'admin' })).status).toBe(200);
    expect(await owners()).toBe(1);
  });

  it('needs the right password and limits the attempts', async () => {
    const member = await add('m@example.test', 'member');
    expect((await a.owner.request('POST', `${ws()}/ownership-offers`, { userId: member.userId })).status).toBe(422);
    for (let i = 0; i < 5; i++) {
      expect((await offer(a.owner, member.userId, 'wrong-password-wrong')).body.error.code).toBe('password_incorrect');
    }
    expect((await offer(a.owner, member.userId)).status).toBe(429);
    const invite = await a.owner.request('POST', `${ws()}/invitations`, { email: 'o@example.test', role: 'owner', password: PASSWORD });
    expect(invite.status).toBe(429);
    expect(await admin('SELECT 1 FROM ownership_offers')).toHaveLength(0);
  });

  it('refuses an Owner invitation without the password', async () => {
    const invite = (password?: string) =>
      a.owner.request('POST', `${ws()}/invitations`, { email: 'o@example.test', role: 'owner', password });
    expect((await invite()).status).toBe(422);
    expect((await invite('wrong-password-wrong')).status).toBe(403);
    expect(await admin('SELECT 1 FROM invitations')).toHaveLength(0);
  });

  it('can be accepted by nobody but the recipient, in no other workspace', async () => {
    const member = await add('m@example.test', 'member');
    const bystander = await add('n@example.test', 'admin');
    const b = await createTenantB(app);
    const sent = await offer(a.owner, member.userId);
    for (const client of [a.owner, bystander.client, b.owner]) {
      expect((await client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
    }
    expect((await b.owner.request('POST', `${ws(b.workspaceId)}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
    expect((await bystander.client.request('DELETE', `${ws()}/ownership-offers/${sent.body.id}`)).status).toBe(404);
    expect((await bystander.client.request('GET', `${ws()}/ownership-offers`)).body.items).toEqual([]);
    expect((await offer(a.owner, b.userId)).status).toBe(404);
    expect(await owners()).toBe(1);
  });

  it.each(['expired', 'withdrawn', 'declined', 'replaced'] as const)('cannot be accepted once %s', async (how) => {
    const member = await add('m@example.test', 'member');
    const sent = await offer(a.owner, member.userId);
    const path = `${ws()}/ownership-offers/${sent.body.id}`;
    if (how === 'expired') await admin("UPDATE ownership_offers SET expires_at = now() - interval '1 second'");
    if (how === 'withdrawn') expect((await a.owner.request('DELETE', path)).status).toBe(204);
    if (how === 'declined') expect((await member.client.request('DELETE', path)).status).toBe(204);
    if (how === 'replaced') expect((await offer(a.owner, member.userId)).status).toBe(201);
    expect((await member.client.request('POST', `${path}/accept`)).status).toBe(404);
    expect(await roleOf(member.userId)).toBe('member');
  });

  it('ends when the offering owner steps down, even if that owner returns', async () => {
    const second = await add('o2@example.test', 'owner');
    const member = await add('m@example.test', 'member');
    const sent = await offer(second.client, member.userId);
    expect((await second.client.request('PATCH', `${ws()}/members/${second.userId}`, { role: 'member' })).status).toBe(200);
    const again = await offer(a.owner, second.userId);
    expect((await second.client.request('POST', `${ws()}/ownership-offers/${again.body.id}/accept`)).status).toBe(200);
    expect((await member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
  });

  it('ends when the recipient leaves and returns', async () => {
    const member = await add('m@example.test', 'member');
    const sent = await offer(a.owner, member.userId);
    expect((await member.client.request('DELETE', `${ws()}/membership`)).status).toBe(204);
    const token = (await a.owner.request('POST', `${ws()}/invitations`, { email: 'm@example.test', role: 'member' })).body.token;
    expect((await member.client.request('POST', '/api/v1/invitations/accept', { token })).status).toBe(201);
    expect((await member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
  });

  it('never leaves a workspace without an owner when acceptance races with leaving', async () => {
    for (let round = 0; round < 5; round++) {
      await reset();
      a = await setupOwner(app);
      const member = await add('m@example.test', 'member');
      const sent = await offer(a.owner, member.userId);
      const [accepted, left] = await Promise.all([
        member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`),
        a.owner.request('DELETE', `${ws()}/membership`),
      ]);
      expect([[200, 204], [200, 409], [404, 409]]).toContainEqual([accepted.status, left.status]);
      expect(await owners()).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('leaving and existing sessions', () => {
  it('lets members and admins leave, keeping the account', async () => {
    for (const role of ['member', 'admin'] as const) {
      const leaver = await add(`${role}@example.test`, role);
      expect((await leaver.client.request('DELETE', `${ws()}/membership`)).status).toBe(204);
      expect((await leaver.client.request('GET', ws())).status).toBe(404);
      expect((await leaver.client.request('GET', '/api/v1/me')).body.workspaces).toEqual([]);
    }
  });

  it('applies removal, demotion and leaving to the next request of the same session', async () => {
    const adminUser = await add('ad@example.test', 'admin');
    expect((await adminUser.client.request('PATCH', ws(), { name: 'Before' })).status).toBe(200);
    await a.owner.request('PATCH', `${ws()}/members/${adminUser.userId}`, { role: 'member' });
    expect((await adminUser.client.request('PATCH', ws(), { name: 'After' })).status).toBe(403);
    await a.owner.request('DELETE', `${ws()}/members/${adminUser.userId}`);
    expect((await adminUser.client.request('GET', `${ws()}/members`)).status).toBe(404);
    expect((await adminUser.client.request('POST', `${ws()}/jobs/demo`)).status).toBe(404);
  });

  it('keeps one owner when two owners leave at once', async () => {
    const second = await add('o2@example.test', 'owner');
    const results = await Promise.all([
      a.owner.request('DELETE', `${ws()}/membership`),
      second.client.request('DELETE', `${ws()}/membership`),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
    expect(await owners()).toBe(1);
  });

  it('does not treat another spelling of the only workspace as a second one', async () => {
    const response = await a.owner.request('DELETE', ws(a.workspaceId.toUpperCase()), { confirmName: 'Tenant A' });
    expect(response.body.error.code).toBe('last_workspace');
  });

  it('keeps one pending offer and invitation when they are created at once', async () => {
    const member = await add('m@example.test', 'member');
    const offers = await Promise.all([offer(a.owner, member.userId), offer(a.owner, member.userId)]);
    const invite = () => a.owner.request('POST', `${ws()}/invitations`, { email: 'x@example.test', role: 'member' });
    const invites = await Promise.all([invite(), invite()]);
    expect([...offers, ...invites].map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(await admin('SELECT 1 FROM ownership_offers WHERE revoked_at IS NULL')).toHaveLength(1);
    expect(await admin("SELECT 1 FROM invitations WHERE email = 'x@example.test' AND revoked_at IS NULL")).toHaveLength(1);
  });
});

describe('database defence with the API role', () => {
  let db: PrismaClient;
  beforeAll(() => { db = createClient(urls.app, { max: 3 }); });
  afterAll(async () => { await db.$disconnect(); });

  const as = <T>(userId: string, fn: (tx: Tx) => Promise<T>, isolationLevel?: 'RepeatableRead' | 'Serializable') =>
    db.$transaction(async (tx) => {
      await setContext(tx, { userId, workspaceId: a.workspaceId });
      return fn(tx);
    }, { isolationLevel });
  const key = (userId: string) => ({ workspaceId_userId: { workspaceId: a.workspaceId, userId } });

  it('refuses any change to another owner and any grant of ownership to another person', async () => {
    const second = await add('o2@example.test', 'owner');
    const member = await add('m@example.test', 'member');
    const attempts: ((tx: Tx) => Promise<unknown>)[] = [
      (tx: Tx) => tx.membership.update({ where: key(second.userId), data: { role: 'member' } }),
      (tx: Tx) => tx.membership.delete({ where: key(second.userId) }),
      (tx: Tx) => tx.membership.update({ where: key(member.userId), data: { role: 'owner' } }),
      (tx: Tx) => tx.membership.update({ where: key(a.userId), data: { userId: 'someone-else' } }),
      (tx: Tx) => tx.workspace.delete({ where: { id: a.workspaceId } }),
    ];
    for (const attempt of attempts) await expect(as(a.userId, attempt)).rejects.toThrow();
    const b = await createTenantB(app);
    await expect(as(a.userId, (tx) =>
      tx.membership.create({ data: { workspaceId: a.workspaceId, userId: b.userId, role: 'owner' } }),
    )).rejects.toThrow();
    expect(await owners()).toBe(2);
  });

  it('does not let an account be deleted or renumbered, which would cascade into memberships', async () => {
    const second = await add('o2@example.test', 'owner');
    const denied = /permission denied|denied access/i;
    await expect(as(a.userId, (tx) => tx.user.delete({ where: { id: second.userId } }))).rejects.toThrow(denied);
    await expect(as(a.userId, (tx) => tx.user.update({ where: { id: second.userId }, data: { id: 'moved' } }))).rejects.toThrow(denied);
    await as(a.userId, (tx) => tx.user.update({ where: { id: a.userId }, data: { name: 'Renamed' } }));
    expect(await owners()).toBe(2);
  });

  it('does not let a runtime role attach the privileged trigger function elsewhere', async () => {
    await expect(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('CREATE TEMP TABLE probe (workspace_id uuid) ON COMMIT DROP');
      await tx.$executeRawUnsafe('CREATE TRIGGER probe AFTER DELETE ON probe FOR EACH ROW EXECUTE FUNCTION public.require_workspace_owner()');
    })).rejects.toThrow(/permission denied for function/);
  });

  it('runs application transactions as read committed whatever the server default is', async () => {
    const url = new URL(urls.app);
    url.searchParams.set('options', '-c default_transaction_isolation=serializable');
    const strict = createClient(url.href, { max: 1 });
    const level = (tx: Tx) => tx.$queryRaw<{ transaction_isolation: string }[]>`SHOW transaction_isolation`;
    expect((await strict.$transaction(level))[0]?.transaction_isolation).toBe('serializable');
    expect((await withContext(strict, {}, level))[0]?.transaction_isolation).toBe('read committed');
    await strict.$disconnect();
  });

  it('refuses to leave a workspace without an owner', async () => {
    await expect(as(a.userId, (tx) => tx.membership.update({ where: key(a.userId), data: { role: 'admin' } }))).rejects.toThrow();
    await expect(as(a.userId, (tx) => tx.membership.delete({ where: key(a.userId) }))).rejects.toThrow();
    expect(await owners()).toBe(1);
  });

  it.each([undefined, 'RepeatableRead', 'Serializable'] as const)('holds under concurrent transactions (%s)', async (level) => {
    const second = await add('o2@example.test', 'owner');
    let arrived = 0;
    let release = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    const demote = (userId: string) =>
      as(userId, async (tx) => {
        await tx.membership.update({ where: key(userId), data: { role: 'member' } });
        if (++arrived === 2) release();
        await both;
      }, level);
    const results = await Promise.allSettled([demote(a.userId), demote(second.userId)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await owners()).toBe(1);
  });
});

describe('the account response', () => {
  it('keeps session identifiers out of the account response', async () => {
    const me = await a.owner.request('GET', '/api/v1/me');
    expect(Object.keys(me.body.user).sort()).toEqual(['email', 'id', 'name']);
  });
});

describe('operator recovery', () => {
  const request = (over: Partial<RecoveryRequest> = {}): RecoveryRequest => ({
    action: 'grant',
    workspaceId: a.workspaceId,
    email: 'm@example.test',
    operator: 'ops-one',
    reason: 'owner unreachable, identity checked',
    ...over,
  });
  const accountId = async (email: string) => (await admin<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]))[0]?.id;
  const run = async (over: Partial<RecoveryRequest> = {}) =>
    recoverOwner(urls.migrator, request({ confirm: await accountId(over.email ?? 'm@example.test'), ...over }));
  const records = () => admin<{ operator: string; action: string; reason: string }>('SELECT operator, action, reason FROM operator_audit ORDER BY created_at');

  it('changes nothing without confirmation or with a wrong one', async () => {
    const member = await add('m@example.test', 'member');
    expect(await run({ confirm: undefined })).toMatchObject({ applied: false, before: 'member', after: 'owner', ownersAfter: 2 });
    for (const confirm of ['Tenant A', a.userId]) await expect(run({ confirm })).rejects.toThrow(/confirmation/);
    expect(await roleOf(member.userId)).toBe('member');
    expect(await records()).toEqual([]);
  });

  it('grants ownership, then removes the unreachable owner and ends their sessions', async () => {
    const member = await add('m@example.test', 'member');
    const pending = await a.owner.request('POST', `${ws()}/invitations`, { email: 'x@example.test', role: 'owner', password: PASSWORD });
    const sent = await offer(a.owner, member.userId);
    expect(await run()).toMatchObject({ applied: true, userId: member.userId, ownersAfter: 2 });
    expect((await member.client.request('GET', '/api/v1/me')).status).toBe(401);
    await member.client.signIn('m@example.test');
    expect((await member.client.request('POST', `${ws()}/ownership-offers/${sent.body.id}/accept`)).status).toBe(404);
    expect(await run({ action: 'remove', email: a.email })).toMatchObject({ applied: true, ownersAfter: 1 });
    expect((await a.owner.request('GET', '/api/v1/me')).status).toBe(401);
    expect((await new Client(app.url).request('POST', '/api/v1/invitations/accept', {
      token: pending.body.token, name: 'X', password: PASSWORD,
    })).status).toBe(403);
    expect(await records()).toEqual([
      { operator: 'ops-one', action: 'operator.owner.granted', reason: 'owner unreachable, identity checked' },
      { operator: 'ops-one', action: 'operator.owner.removed', reason: 'owner unreachable, identity checked' },
    ]);
    expect(await admin("SELECT 1 FROM audit_logs WHERE action LIKE 'operator.%' AND actor_user_id IS NULL")).toHaveLength(2);
  });

  it('demotes to member on revoke', async () => {
    const second = await add('m@example.test', 'owner');
    expect(await run({ action: 'revoke' })).toMatchObject({ applied: true, after: 'member' });
    expect(await roleOf(second.userId)).toBe('member');
    expect((await second.client.request('GET', ws())).status).toBe(401);
  });

  it('refuses to leave no owner, unknown targets and runtime roles', async () => {
    await expect(run({ action: 'revoke', email: a.email })).rejects.toThrow(/without an owner/);
    await expect(run({ action: 'remove', email: a.email })).rejects.toThrow(/without an owner/);
    await expect(run({ email: 'nobody@example.test' })).rejects.toThrow(/No account/);
    await expect(run({ workspaceId: crypto.randomUUID() })).rejects.toThrow(/Workspace not found/);
    await expect(run({ operator: ' ' })).rejects.toThrow(/operator/);
    await add('m@example.test', 'member');
    await expect(recoverOwner(urls.app, request())).rejects.toThrow();
    await expect(recoverOwner(urls.worker, request())).rejects.toThrow();
    expect(await records()).toEqual([]);
    expect(await owners()).toBe(1);
  });

  it('prints application-controlled names without control or formatting characters', () => {
    const hostile = `x"$(id)\u001b[2J\u009b\u202e\n`;
    expect(printable(hostile)).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  it('parses only a complete command line', () => {
    const args = ['grant', '--workspace', a.workspaceId, '--email', 'm@example.test', '--operator', 'o', '--reason', 'r'];
    expect(parseRecoveryArgs(args)).toMatchObject({ action: 'grant', confirm: undefined });
    expect(() => parseRecoveryArgs(args.slice(0, -2))).toThrow(/usage/);
    expect(() => parseRecoveryArgs([...args, '--force'])).toThrow();
  });
});

describe('readiness (R-08)', () => {
  const ready = async () => (await new Client(app.url).request('GET', '/api/v1/health/ready')).status;

  it.each([
    ['sessions', 'sessions_guard_epoch'],
    ['memberships', 'memberships_keep_owner'],
    ['workspace_deletions', 'workspace_deletions_guard'],
  ])('is not ready when a safeguard on %s is missing or switched off (%s)', async (table, trigger) => {
    expect(await ready()).toBe(200);
    await admin(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
    try {
      expect(await ready()).toBe(503);
    } finally {
      await admin(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
    }
    expect(await ready()).toBe(200);
  });
});
