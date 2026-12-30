import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertRuntimeRole, createClient, setContext, withContext, withMembership, type PrismaClient } from '@osp/database';
import { urls } from './env.js';
import { PASSWORD, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let db: PrismaClient;
let worker: PrismaClient;
let bJobId: string;

beforeAll(async () => {
  app = await startApp();
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  await a.owner.request('POST', `/api/v1/workspaces/${a.workspaceId}/invitations`, { email: 'ia@example.test', role: 'member' });
  await b.owner.request('POST', `/api/v1/workspaces/${b.workspaceId}/invitations`, { email: 'ib@example.test', role: 'member' });
  await a.owner.request('POST', `/api/v1/workspaces/${a.workspaceId}/jobs/demo`);
  bJobId = (await b.owner.request('POST', `/api/v1/workspaces/${b.workspaceId}/jobs/demo`)).body.id;
  // One pooled connection, so every statement reuses the same session.
  db = createClient(urls.app, { max: 1 });
  worker = createClient(urls.worker, { max: 1 });
});
afterAll(async () => {
  await db.$disconnect();
  await worker.$disconnect();
  await app.close();
});

const inA = <T>(fn: Parameters<typeof withContext<T>>[2]) =>
  withContext(db, { userId: a.userId, workspaceId: a.workspaceId }, fn);

const counts = async (client: PrismaClient) => ({
  workspaces: await client.workspace.count(),
  memberships: await client.membership.count(),
  invitations: await client.invitation.count(),
  offers: await client.ownershipOffer.count(),
  auditLogs: await client.auditLog.count(),
  jobs: await client.job.count(),
  outbox: await client.jobOutbox.count(),
});

describe('API cross-tenant access', () => {
  it('hides every resource of the other workspace', async () => {
    const base = `/api/v1/workspaces/${b.workspaceId}`;
    const attempts: [string, string, unknown?][] = [
      ['GET', base], ['PATCH', base, { name: 'x' }], ['DELETE', base, { confirmName: 'Tenant B' }],
      ['GET', `${base}/members`], ['PATCH', `${base}/members/${b.userId}`, { role: 'member' }],
      ['DELETE', `${base}/members/${b.userId}`], ['GET', `${base}/invitations`],
      ['POST', `${base}/invitations`, { email: 'z@example.test', role: 'member' }],
      ['POST', `${base}/jobs/demo`], ['GET', `${base}/jobs/${bJobId}`],
      ['DELETE', `${base}/membership`], ['GET', `${base}/ownership-offers`],
      ['POST', `${base}/ownership-offers`, { userId: b.userId, password: PASSWORD }],
      ['POST', `/api/v1/workspaces/${a.workspaceId}/ownership-offers`, { userId: b.userId, password: PASSWORD }],
      ['GET', `/api/v1/workspaces/${a.workspaceId}/jobs/${bJobId}`],
      ['PATCH', `/api/v1/workspaces/${a.workspaceId}/members/${b.userId}`, { role: 'member' }],
    ];
    for (const [method, path, body] of attempts) {
      expect((await a.owner.request(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    const list = await a.owner.request('GET', '/api/v1/workspaces');
    expect(list.body.items.map((w: { id: string }) => w.id)).toEqual([a.workspaceId]);
    expect(await admin('SELECT name FROM workspaces WHERE id = $1', [b.workspaceId])).toEqual([{ name: 'Tenant B' }]);
  });

  it('refuses the application layer entry for a non-member', async () => {
    await expect(withMembership(db, a.userId, b.workspaceId, async () => 1)).rejects.toThrow(/Not a member/);
    await expect(withMembership(db, a.userId, "' OR 1=1 --", async () => 1)).rejects.toThrow(/Not a member/);
  });
});

describe('row-level security with the runtime roles', () => {
  it('runs as roles that own nothing and cannot bypass RLS', async () => {
    const roles = await admin<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; owned: string }>(
      `SELECT rolname, rolsuper, rolbypassrls,
         (SELECT count(*) FROM pg_tables t WHERE t.tableowner = r.rolname) AS owned
       FROM pg_roles r WHERE rolname IN ('osp_app','osp_worker') ORDER BY rolname`,
    );
    expect(roles).toEqual([
      { rolname: 'osp_app', rolsuper: false, rolbypassrls: false, owned: '0' },
      { rolname: 'osp_worker', rolsuper: false, rolbypassrls: false, owned: '0' },
    ]);
    await expect(assertRuntimeRole(db)).resolves.toBeUndefined();
    for (const url of [urls.admin, urls.migrator]) {
      const privileged = createClient(url, { max: 1 });
      await expect(assertRuntimeRole(privileged)).rejects.toThrow(/Refusing to start/);
      await privileged.$disconnect();
    }
  });

  it('enables RLS on every table with a workspace_id', async () => {
    const unprotected = await admin(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
         AND (c.relname = 'workspaces' OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id'))`,
    );
    expect(unprotected).toEqual([]);
  });

  it('returns nothing without a context', async () => {
    expect(await counts(db)).toEqual({ workspaces: 0, memberships: 0, invitations: 0, offers: 0, auditLogs: 0, jobs: 0, outbox: 0 });
  });

  it('shows only the current tenant', async () => {
    await inA(async (tx) => {
      for (const rows of [
        await tx.membership.findMany(), await tx.invitation.findMany(), await tx.auditLog.findMany(),
        await tx.job.findMany(), await tx.jobOutbox.findMany(),
      ]) {
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.workspaceId === a.workspaceId)).toBe(true);
      }
      expect((await tx.workspace.findMany()).map((w) => w.id)).toEqual([a.workspaceId]);
    });
  });

  it('cannot write into or change the other tenant', async () => {
    const ws = b.workspaceId;
    const inserts = [
      () => inA((tx) => tx.membership.create({ data: { workspaceId: ws, userId: a.userId, role: 'owner' } })),
      () => inA((tx) => tx.invitation.create({ data: { workspaceId: ws, email: 'x@example.test', role: 'owner', tokenHash: 'h1', createdById: a.userId, expiresAt: new Date() } })),
      () => inA((tx) => tx.auditLog.create({ data: { workspaceId: ws, action: 'x', targetType: 'x', targetId: 'x' } })),
      () => inA((tx) => tx.job.create({ data: { workspaceId: ws, type: 'x', idempotencyKey: 'x', createdById: a.userId } })),
      () => inA((tx) => tx.jobOutbox.create({ data: { workspaceId: ws, jobId: bJobId } })),
      () => inA((tx) => tx.workspace.create({ data: { id: crypto.randomUUID(), name: 'x' } })),
      // Moving an own row into the other tenant violates WITH CHECK.
      () => inA((tx) => tx.membership.updateMany({ where: { userId: a.userId }, data: { workspaceId: ws } })),
    ];
    for (const insert of inserts) await expect(insert()).rejects.toThrow();
    await inA(async (tx) => {
      expect((await tx.workspace.updateMany({ where: { id: ws }, data: { name: 'x' } })).count).toBe(0);
      expect((await tx.membership.deleteMany({ where: { workspaceId: ws } })).count).toBe(0);
      expect((await tx.invitation.updateMany({ where: { workspaceId: ws }, data: { revokedAt: new Date() } })).count).toBe(0);
    });
    await expect(inA((tx) => tx.workspace.deleteMany({ where: { id: ws } }))).rejects.toThrow(/permission denied/);
    expect(await admin('SELECT 1 FROM memberships WHERE workspace_id = $1', [ws])).toHaveLength(1);
  });

  it('does not let the app role rewrite the audit log or weaken policies', async () => {
    await expect(inA((tx) => tx.auditLog.deleteMany())).rejects.toThrow();
    await expect(inA((tx) => tx.auditLog.updateMany({ data: { action: 'x' } }))).rejects.toThrow();
    await expect(db.$executeRawUnsafe('ALTER TABLE jobs DISABLE ROW LEVEL SECURITY')).rejects.toThrow();
    await expect(db.$executeRawUnsafe('SET ROLE osp_migrator')).rejects.toThrow();
    await expect(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL row_security = off');
      return tx.job.findMany();
    })).rejects.toThrow();
  });

  it('does not leak context through the pool after commit or rollback', async () => {
    const pid = async () => (await db.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]?.pid;
    const before = await pid();
    await inA(async (tx) => { expect(await tx.job.count()).toBeGreaterThan(0); });
    expect(await counts(db)).toMatchObject({ jobs: 0, memberships: 0, workspaces: 0 });
    await expect(inA(async (tx) => { await tx.job.count(); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect(await counts(db)).toMatchObject({ jobs: 0, memberships: 0, workspaces: 0 });
    expect(await pid()).toBe(before);
    // The next tenant on the same connection sees only itself.
    await withContext(db, { userId: b.userId, workspaceId: b.workspaceId }, async (tx) => {
      expect((await tx.job.findMany()).map((j) => j.workspaceId)).toEqual([b.workspaceId]);
    });
  });

  it('keeps concurrent transactions separate', async () => {
    const pooled = createClient(urls.app, { max: 3 });
    await Promise.all(Array.from({ length: 30 }, (_, i) => {
      const t = i % 2 ? a : b;
      return pooled.$transaction(async (tx) => {
        await setContext(tx, { workspaceId: t.workspaceId });
        const rows = await tx.membership.findMany();
        expect(rows.map((r) => r.workspaceId)).toEqual([t.workspaceId]);
      }, { maxWait: 10_000 });
    }));
    await pooled.$disconnect();
  });

  it('keeps the worker away from identity data and unscoped jobs', async () => {
    await expect(worker.user.count()).rejects.toThrow();
    await expect(worker.session.count()).rejects.toThrow();
    await expect(worker.account.count()).rejects.toThrow();
    await expect(worker.invitation.count()).rejects.toThrow();
    await expect(worker.ownershipOffer.count()).rejects.toThrow();
    await expect(worker.operatorAudit.count()).rejects.toThrow();
    await expect(db.operatorAudit.count()).rejects.toThrow();
    expect(await worker.job.count()).toBe(0);
    await withContext(worker, { workspaceId: a.workspaceId }, async (tx) => {
      expect((await tx.job.updateMany({ where: { id: bJobId }, data: { error: 'x' } })).count).toBe(0);
    });
  });
});
