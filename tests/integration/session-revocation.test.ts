import { inspect } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type PrismaClient } from '@osp/database';
import { recoverOwner, type RecoveryAction } from '@osp/database/recover-owner';
import { urls } from './env.js';
import { Client, PASSWORD, addMember, admin, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let db: PrismaClient;
beforeAll(async () => {
  app = await startApp();
  db = createClient(urls.app, { max: 2 });
});
afterAll(async () => {
  await db.$disconnect();
  await app.close();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
});

const ws = () => `/api/v1/workspaces/${a.workspaceId}`;
const EMAIL = 'm@example.test';

const recover = async (action: RecoveryAction, email = EMAIL) => {
  const [user] = await admin<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  return recoverOwner(urls.migrator, {
    action, email, workspaceId: a.workspaceId, operator: 'ops', reason: 'test', confirm: user?.id,
  });
};

type Waiter = readonly [role: 'osp_app' | 'osp_migrator', statement: string];

const recoveryAtWorkspace: Waiter = ['osp_migrator', 'SELECT name FROM workspaces'];
const recoveryAtAccount: Waiter = ['osp_migrator', 'pg_advisory_xact_lock(hashtextextended'];
const requestAtAccount: Waiter = ['osp_app', 'pg_advisory_xact_lock_shared(hashtextextended'];
const requestAtAudit: Waiter = ['osp_app', 'INSERT INTO "public"."audit_logs"'];
const requestAtWorkspace: Waiter = ['osp_app', 'SELECT id FROM workspaces'];
const requestAtSessionDelete: Waiter = ['osp_app', 'DELETE FROM "public"."sessions"'];
const signInAtAccount: Waiter = ['osp_app', '"public"."accounts"'];
const signInAtSessionInsert: Waiter = ['osp_app', 'INSERT INTO "public"."sessions"'];
const requestAtPause: Waiter = ['osp_app', 'pg_advisory_xact_lock_shared(7, 7)'];

const blocked = async (...expected: Waiter[]) => {
  let waiting: { usename: string; query: string }[] = [];
  for (let i = 0; i < 200; i++) {
    waiting = await admin<{ usename: string; query: string }>(
      "SELECT usename, query FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    const unmatched = [...waiting];
    const found = expected.every(([role, statement]) => {
      const at = unmatched.findIndex((entry) => entry.usename === role && entry.query.includes(statement));
      if (at >= 0) unmatched.splice(at, 1);
      return at >= 0;
    });
    if (found) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Expected waits ${JSON.stringify(expected)}, found ${JSON.stringify(waiting)}`);
};

async function holding(statement: string, fn: (release: () => Promise<void>) => Promise<void>) {
  const client = new pg.Client({ connectionString: urls.admin });
  await client.connect();
  let held = true;
  const release = async () => {
    if (held) await client.query('COMMIT');
    held = false;
  };
  try {
    await client.query('BEGIN');
    await client.query(statement);
    await fn(release);
  } finally {
    await release();
    await client.end();
  }
}
const workspaceRow = () => `SELECT 1 FROM workspaces WHERE id = '${a.workspaceId}' FOR UPDATE`;

const sessionsOf = (userId: string) => admin('SELECT 1 FROM sessions WHERE user_id = $1', [userId]);

describe('recovery takes effect before a waiting request is authorized', () => {
  type Attempt = (client: Client, targetId: string) => ReturnType<Client['request']>;
  const operations: [string, Attempt][] = [
    ['create a workspace', (c) => c.request('POST', '/api/v1/workspaces', { name: 'Taken' })],
    ['promote a member', (c, id) => c.request('PATCH', `${ws()}/members/${id}`, { role: 'admin' })],
    ['rename the workspace', (c) => c.request('PATCH', ws(), { name: 'Taken' })],
    ['read member addresses', (c) => c.request('GET', `${ws()}/members`)],
    ['queue a job', (c) => c.request('POST', `${ws()}/jobs/demo`)],
    ['list its workspaces', (c) => c.request('GET', '/api/v1/me')],
  ];

  it.each(operations)('refuses to %s', async (_label, attempt) => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    const target = await addMember(app, a.owner, a.workspaceId, 't@example.test', 'member');
    let status = 0;
    await holding(workspaceRow(), async (release) => {
      const recovery = recover('grant');
      await blocked(recoveryAtWorkspace);
      const request = attempt(member.client, target.userId);
      await blocked(recoveryAtWorkspace, requestAtAccount);
      await release();
      await recovery;
      status = (await request).status;
    });
    expect(status).toBe(401);
    expect(await admin('SELECT name FROM workspaces')).toEqual([{ name: 'Tenant A' }]);
    expect(await admin("SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin'", [target.userId])).toEqual([]);
    expect(await admin('SELECT 1 FROM jobs')).toEqual([]);
  });

  it('refuses an invitation accepted with an ended session', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    const second = await a.owner.request('POST', '/api/v1/workspaces', { name: 'Second' });
    const invite = await a.owner.request('POST', `/api/v1/workspaces/${second.body.id}/invitations`, { email: EMAIL, role: 'member' });
    let status = 0;
    await holding(workspaceRow(), async (release) => {
      const recovery = recover('grant');
      await blocked(recoveryAtWorkspace);
      const request = member.client.request('POST', '/api/v1/invitations/accept', { token: invite.body.token });
      await blocked(recoveryAtWorkspace, requestAtAccount);
      await release();
      await recovery;
      status = (await request).status;
    });
    expect(status).toBe(401);
    expect(await admin('SELECT 1 FROM memberships WHERE workspace_id = $1', [second.body.id])).toHaveLength(1);
  });
});

describe('a request authorized before recovery', () => {
  it('completes first, and nothing further is possible with that session', async () => {
    const owner = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    let status = 0;
    await holding('LOCK TABLE audit_logs IN EXCLUSIVE MODE', async (release) => {
      const request = owner.client.request('POST', '/api/v1/workspaces', { name: 'Before' });
      await blocked(requestAtAudit);
      const recovery = recover('revoke');
      await blocked(recoveryAtAccount, requestAtAudit);
      expect(await sessionsOf(owner.userId)).toHaveLength(1);
      await release();
      status = (await request).status;
      await recovery;
    });
    expect(status).toBe(201);
    expect((await owner.client.request('POST', '/api/v1/workspaces', { name: 'After' })).status).toBe(401);
    expect(await admin('SELECT 1 FROM workspaces')).toHaveLength(2);
  });
});

describe('recovery waiting for a running request', () => {
  it('is not overtaken by later requests of that account', async () => {
    const owner = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    let statuses: number[] = [];
    await holding('LOCK TABLE audit_logs IN EXCLUSIVE MODE', async (release) => {
      const running = owner.client.request('POST', '/api/v1/workspaces', { name: 'Before' });
      await blocked(requestAtAudit);
      const recovery = recover('revoke');
      await blocked(recoveryAtAccount, requestAtAudit);
      const later = owner.client.request('GET', '/api/v1/me');
      await blocked(recoveryAtAccount, requestAtAudit, requestAtAccount);
      await release();
      await recovery;
      statuses = [(await running).status, (await later).status];
    });
    expect(statuses).toEqual([201, 401]);
  });

  it('gives up without changes when it cannot get its locks', async () => {
    const { userId } = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    const [user] = await admin<{ id: string }>('SELECT id FROM users WHERE email = $1', [EMAIL]);
    await holding(workspaceRow(), async () => {
      const request = { action: 'grant' as const, email: EMAIL, workspaceId: a.workspaceId, operator: 'ops', reason: 'test', confirm: user?.id };
      await expect(recoverOwner(urls.migrator, request, 200)).rejects.toThrow('Nothing changed; run it again');
    });
    expect(await sessionsOf(userId)).toHaveLength(1);
    expect(await admin('SELECT 1 FROM security_state')).toEqual([]);
    expect(await admin('SELECT 1 FROM operator_audit')).toEqual([]);
  });

  it('takes no lock for a dry run while the workspace is busy', async () => {
    await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    await holding(workspaceRow(), async () => {
      const request = { action: 'grant' as const, email: EMAIL, workspaceId: a.workspaceId, operator: 'ops', reason: 'test' };
      expect((await recoverOwner(urls.migrator, request, 500)).applied).toBe(false);
    });
  });

  it('does not make a dry run wait for running requests', async () => {
    const owner = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    await holding('LOCK TABLE audit_logs IN EXCLUSIVE MODE', async (release) => {
      const running = owner.client.request('POST', '/api/v1/workspaces', { name: 'Before' });
      await blocked(requestAtAudit);
      const request = { action: 'revoke' as const, email: EMAIL, workspaceId: a.workspaceId, operator: 'ops', reason: 'test' };
      expect((await recoverOwner(urls.migrator, request, 2000)).applied).toBe(false);
      await release();
      await running;
    });
  });
});

describe('authority that ends while a request waits for the workspace', () => {
  it('refuses a session that expired meanwhile', async () => {
    const owner = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    let status = 0;
    await holding(workspaceRow(), async (release) => {
      const request = owner.client.request('PATCH', ws(), { name: 'Late' });
      await blocked(requestAtWorkspace);
      await admin("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [owner.userId]);
      await release();
      status = (await request).status;
    });
    expect(status).toBe(401);
    expect(await admin('SELECT name FROM workspaces')).toEqual([{ name: 'Tenant A' }]);
  });

  it('does not queue a job for a member removed meanwhile', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    let statuses: number[] = [];
    await holding(workspaceRow(), async (release) => {
      const removal = a.owner.request('DELETE', `${ws()}/members/${member.userId}`);
      await blocked(requestAtWorkspace);
      const job = member.client.request('POST', `${ws()}/jobs/demo`);
      await blocked(requestAtWorkspace, requestAtWorkspace);
      await release();
      statuses = [(await removal).status, (await job).status];
    });
    expect(statuses).toEqual([204, 404]);
    expect(await admin('SELECT 1 FROM jobs')).toEqual([]);
  });
});

describe('a sign-out that cannot end the session', () => {
  it('reports failure, keeps the cookie and succeeds when tried again', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    await admin("CREATE FUNCTION test_refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$");
    await admin('CREATE TRIGGER test_refuse_delete BEFORE DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION test_refuse_delete()');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await member.client.request('POST', '/api/auth/sign-out', {})).status).toBe(503);
      expect((await member.client.request('GET', '/api/v1/me')).status).toBe(200);
      expect(await sessionsOf(member.userId)).toHaveLength(1);
    } finally {
      spy.mockRestore();
      await admin('DROP TRIGGER test_refuse_delete ON sessions');
      await admin('DROP FUNCTION test_refuse_delete()');
    }
    expect((await member.client.request('POST', '/api/auth/sign-out', {})).status).toBe(200);
    expect(await sessionsOf(member.userId)).toEqual([]);
  });
});

describe('sign-out overlapping a request', () => {
  it('waits for a request that was already authorized', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    let created = 0;
    let left = 0;
    await holding('LOCK TABLE audit_logs IN EXCLUSIVE MODE', async (release) => {
      const request = member.client.request('POST', '/api/v1/workspaces', { name: 'Before' });
      await blocked(requestAtAudit);
      const signOut = member.client.request('POST', '/api/auth/sign-out', {});
      await blocked(requestAtAudit, requestAtSessionDelete);
      expect(await sessionsOf(member.userId)).toHaveLength(1);
      await release();
      created = (await request).status;
      left = (await signOut).status;
    });
    expect([created, left]).toEqual([201, 200]);
    expect(await sessionsOf(member.userId)).toEqual([]);
  });

  it('does not deadlock with a recovery that already holds the account', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    let left = 0;
    await holding(workspaceRow(), async (release) => {
      const recovery = recover('grant');
      await blocked(recoveryAtWorkspace);
      const signOut = member.client.request('POST', '/api/auth/sign-out', {});
      await blocked(recoveryAtWorkspace, requestAtSessionDelete);
      await release();
      await recovery;
      left = (await signOut).status;
    });
    expect(left).toBe(200);
    expect(await sessionsOf(member.userId)).toEqual([]);
  });

  it('refuses a request that arrives while the session is being ended', async () => {
    const member = await addMember(app, a.owner, a.workspaceId, EMAIL, 'owner');
    let status = 0;
    await holding(`DELETE FROM sessions WHERE user_id = '${member.userId}'`, async (release) => {
      const request = member.client.request('POST', '/api/v1/workspaces', { name: 'After' });
      await blocked(requestAtAccount);
      await release();
      status = (await request).status;
    });
    expect(status).toBe(401);
    expect(await admin('SELECT 1 FROM workspaces')).toHaveLength(1);
  });
});

describe('sign-in overlapping recovery', () => {
  const member = () => addMember(app, a.owner, a.workspaceId, EMAIL, 'member');

  it('rejects an attempt that started earlier and finishes after recovery', async () => {
    const { userId } = await member();
    const stale = new Client(app.url);
    let status = 0;
    await holding('LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE', async (release) => {
      const attempt = stale.signIn(EMAIL);
      await blocked(signInAtAccount);
      await recover('grant');
      await release();
      status = (await attempt).status;
    });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(await sessionsOf(userId)).toEqual([]);
    expect((await stale.request('GET', '/api/v1/me')).status).toBe(401);
  });

  it('rejects an attempt made while recovery is still uncommitted', async () => {
    const { userId } = await member();
    const stale = new Client(app.url);
    let status = 0;
    let body = '';
    const output: unknown[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void output.push(...args)));
    try {
      await holding(workspaceRow(), async (release) => {
        const recovery = recover('grant');
        await blocked(recoveryAtWorkspace);
        const attempt = stale.signIn(EMAIL);
        await blocked(recoveryAtWorkspace, signInAtSessionInsert);
        await release();
        await recovery;
        const response = await attempt;
        status = response.status;
        body = JSON.stringify(response.body);
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(status).toBeGreaterThanOrEqual(400);
    expect(await sessionsOf(userId)).toEqual([]);
    expect(body).not.toMatch(/recover|prisma|session\.create/i);
    const logged = output
      .map((entry) => inspect(entry, { depth: 10 }))
      .join('\n');
    expect(logged).toContain('before the account was recovered');
    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toMatch(/\btoken\b|\bpassword:/i);
  });

  it('removes a session that the API role inserted before recovery could run', async () => {
    const { userId } = await member();
    await admin('DELETE FROM sessions WHERE user_id = $1', [userId]);
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "INSERT INTO sessions (id, token, user_id, expires_at, updated_at, auth_epoch) VALUES ('early', 'early', $1, now() + interval '1 day', now(), 0)",
        [userId],
      );
      const recovery = recover('grant');
      await blocked(recoveryAtAccount);
      await client.query('COMMIT');
      await recovery;
    } finally {
      await client.end();
    }
    expect(await sessionsOf(userId)).toEqual([]);
  });

  it('accepts new sign-ins after each recovery and leaves other accounts alone', async () => {
    const { userId } = await member();
    for (const action of ['grant', 'revoke'] as const) {
      await recover(action);
      const fresh = new Client(app.url);
      expect((await fresh.signIn(EMAIL)).status).toBe(200);
      expect((await fresh.request('GET', '/api/v1/me')).status).toBe(200);
    }
    expect(await sessionsOf(userId)).toHaveLength(1);
    expect((await a.owner.request('GET', '/api/v1/me')).status).toBe(200);
    expect((await new Client(app.url).signIn(a.email)).status).toBe(200);
  });

  it('does not let the API role create a stale session or lower the required epoch', async () => {
    const { userId } = await member();
    await recover('grant');
    const insert = db.session.create({
      data: { id: 'x', token: 'x', userId, expiresAt: new Date(Date.now() + 60_000), authEpoch: 0 },
    });
    await expect(insert).rejects.toThrow();
    expect(await sessionsOf(userId)).toEqual([]);
    await expect(db.user.update({ where: { id: userId }, data: { sessionsEpoch: 0 } })).rejects.toThrow(/permission denied|denied access/i);
    await expect(db.securityState.update({ where: { id: 1 }, data: { epoch: 0 } })).rejects.toThrow(/permission denied|denied access/i);
    await expect(db.securityState.deleteMany()).rejects.toThrow(/permission denied|denied access/i);
  });
});

const APP_POOL = 10;
const PAUSE = 'SELECT pg_advisory_xact_lock(7, 7)';
type PoolQuery = (this: pg.Pool, ...args: unknown[]) => Promise<unknown>;

function onEpochRead(fn: (pool: pg.Pool) => void) {
  const query = pg.Pool.prototype.query as unknown as PoolQuery;
  return vi.spyOn(pg.Pool.prototype as unknown as { query: PoolQuery }, 'query').mockImplementation(async function (this: pg.Pool, ...args) {
    const result = await query.apply(this, args);
    if (JSON.stringify(args[0]).includes('security_state')) fn(this);
    return result;
  });
}

const occupy = (pool: pg.Pool) =>
  Array.from({ length: APP_POOL }, () => pool.query('SELECT pg_advisory_xact_lock_shared(7, 7)'));

const queued = async (pool: pg.Pool) => {
  for (let i = 0; i < 200; i++) {
    if (pool.waitingCount > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Expected a query waiting for a connection');
};

const epochsOf = (userId: string) =>
  admin<{ auth_epoch: number }>('SELECT auth_epoch FROM sessions WHERE user_id = $1', [userId]);

describe('sign-in waiting for a database connection', () => {
  it('is accepted when the epoch is read after recovery, although it arrived before', async () => {
    const { userId } = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    let pool: pg.Pool | undefined;
    const spy = onEpochRead((seen) => { pool = seen; });
    const client = new Client(app.url);
    let status = 0;
    try {
      expect((await new Client(app.url).signIn(EMAIL)).status).toBe(200);
      const appPool = pool!;
      pool = undefined;
      let busy: Promise<unknown>[] = [];
      await holding(PAUSE, async (release) => {
        busy = occupy(appPool);
        await blocked(...Array<Waiter>(APP_POOL).fill(requestAtPause));
        const attempt = client.signIn(EMAIL);
        await queued(appPool);
        await recover('grant');
        expect(pool).toBeUndefined();
        expect(await sessionsOf(userId)).toEqual([]);
        await release();
        status = (await attempt).status;
      });
      await Promise.all(busy);
    } finally {
      spy.mockRestore();
    }
    expect(status).toBe(200);
    expect(await epochsOf(userId)).toEqual([{ auth_epoch: 1 }]);
    expect((await client.request('GET', '/api/v1/me')).status).toBe(200);
  });

  it('is refused when the epoch was read before recovery and the rest waited', async () => {
    const { userId } = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    const client = new Client(app.url);
    let status = 0;
    await holding(PAUSE, async (release) => {
      let appPool: pg.Pool | undefined;
      let busy: Promise<unknown>[] = [];
      const spy = onEpochRead((seen) => {
        if (appPool) return;
        appPool = seen;
        busy = occupy(seen);
      });
      try {
        const attempt = client.signIn(EMAIL);
        await blocked(...Array<Waiter>(APP_POOL).fill(requestAtPause));
        await queued(appPool!);
        await recover('grant');
        await release();
        status = (await attempt).status;
        await Promise.all(busy);
      } finally {
        spy.mockRestore();
      }
    });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(await sessionsOf(userId)).toEqual([]);
    expect((await client.signIn(EMAIL)).status).toBe(200);
    expect(await epochsOf(userId)).toEqual([{ auth_epoch: 1 }]);
  });
});

describe('session refresh after recovery', () => {
  it.each(['/api/v1/me', '/api/auth/get-session'])('keeps the session and its epoch through %s', async (path) => {
    const { userId } = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
    await recover('grant');
    const client = new Client(app.url);
    expect((await client.signIn(EMAIL)).status).toBe(200);
    await admin("UPDATE sessions SET expires_at = now() + interval '2 days' WHERE user_id = $1", [userId]);
    const read = () => admin<{ id: string; expires_at: Date; auth_epoch: number }>(
      'SELECT id, expires_at, auth_epoch FROM sessions WHERE user_id = $1', [userId]);
    const [before] = await read();
    expect((await client.request('GET', path)).status).toBe(200);
    const after = await read();
    expect(before?.auth_epoch).toBe(1);
    expect(after).toEqual([{ id: before?.id, auth_epoch: 1, expires_at: expect.any(Date) }]);
    expect(after[0]!.expires_at.getTime()).toBeGreaterThan(before!.expires_at.getTime() + 86_400_000);
    expect((await client.request('GET', path)).status).toBe(200);
  });
});

describe('database lock limit of the API and worker', () => {
  it('ends a lock wait after ten seconds', async () => {
    await holding(PAUSE, async () => {
      const started = Date.now();
      await expect(db.$transaction((tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(7, 7)`, { timeout: 30_000 }))
        .rejects.toThrow(/lock timeout|55P03/);
      expect(Date.now() - started).toBeGreaterThan(9_000);
      expect(Date.now() - started).toBeLessThan(15_000);
    });
  }, 30_000);
});

const waitingOn = async (statement: string) => {
  for (let i = 0; i < 200; i++) {
    const rows = await admin(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1",
      [`${statement}%`],
    );
    if (rows.length) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Expected a lock wait in: ${statement}`);
};

function databaseErrors() {
  const seen: { role: string | undefined; code: string | undefined }[] = [];
  const prototype = pg.Client.prototype as unknown as { _handleErrorMessage: (message: { code?: string }) => void };
  const handle = prototype._handleErrorMessage;
  const spy = vi.spyOn(prototype, '_handleErrorMessage').mockImplementation(function (this: pg.Client, message) {
    seen.push({ role: this.user, code: message.code });
    handle.call(this, message);
  });
  return { seen, restore: () => spy.mockRestore() };
}

async function deadlock(timeouts: { recovery: string; api: string }) {
  const errors = databaseErrors();
  const { userId } = await addMember(app, a.owner, a.workspaceId, EMAIL, 'member');
  await admin(`ALTER ROLE osp_migrator SET deadlock_timeout = '${timeouts.recovery}'`);
  await admin(`ALTER ROLE osp_app SET deadlock_timeout = '${timeouts.api}'`);
  let tuned: App | undefined;
  let failure: unknown;
  let status = 0;
  try {
    tuned = await startApp();
    const late = new Client(tuned.url);
    await holding(workspaceRow(), async (releaseWorkspace) => {
      await holding(`SELECT 1 FROM sessions WHERE user_id = '${userId}' FOR UPDATE`, async (releaseSession) => {
        const recovery = recover('grant').catch((error: unknown) => { failure = error; });
        await waitingOn('SELECT 1 FROM sessions');
        expect((await late.signIn(EMAIL)).status).toBe(200);
        await releaseSession();
        await waitingOn('SELECT name FROM workspaces');
        const signOut = late.request('POST', '/api/auth/sign-out', {});
        await waitingOn('DELETE FROM "public"."sessions"');
        await releaseWorkspace();
        await recovery;
        status = (await signOut).status;
      });
    });
  } finally {
    await tuned?.close();
    await admin('ALTER ROLE osp_migrator RESET deadlock_timeout');
    await admin('ALTER ROLE osp_app RESET deadlock_timeout');
    errors.restore();
  }
  return { userId, failure, status, aborted: errors.seen.filter((error) => error.code === '40P01').map((error) => error.role) };
}

const roleOf = (userId: string) => admin('SELECT role FROM memberships WHERE user_id = $1', [userId]);

describe('recovery and a later sign-out in a deadlock', () => {
  it('when recovery is aborted: changes nothing, says so and succeeds when run again', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { userId, failure, status, aborted } = await deadlock({ recovery: '100ms', api: '8s' }).finally(() => spy.mockRestore());
    expect(aborted).toEqual(['osp_migrator']);
    expect(failure).toMatchObject({ message: expect.stringContaining('Nothing changed; run it again') });
    expect(status).toBe(200);
    expect(await roleOf(userId)).toEqual([{ role: 'member' }]);
    expect(await admin('SELECT 1 FROM security_state')).toEqual([]);
    expect(await admin('SELECT 1 FROM operator_audit')).toEqual([]);
    expect(await sessionsOf(userId)).toHaveLength(1);
    expect((await recover('grant')).applied).toBe(true);
    expect(await sessionsOf(userId)).toEqual([]);
  });

  it('when sign-out is aborted: reports failure and recovery ends every session', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { userId, failure, status, aborted } = await deadlock({ recovery: '20s', api: '3s' }).finally(() => spy.mockRestore());
    expect(aborted).toEqual(['osp_app']);
    expect(failure).toBeUndefined();
    expect(status).toBe(503);
    expect(await roleOf(userId)).toEqual([{ role: 'owner' }]);
    expect(await sessionsOf(userId)).toEqual([]);
  });
});

describe('authentication routes', () => {
  it('serves only sign-in, sign-out and the session lookup', async () => {
    const routes = [
      ['POST', 'change-password'], ['POST', 'update-user'], ['POST', 'update-session'], ['POST', 'revoke-sessions'],
      ['POST', 'revoke-other-sessions'], ['POST', 'verify-password'], ['GET', 'list-sessions'], ['GET', 'list-accounts'],
      ['POST', 'sign-in/email/'], ['POST', 'SIGN-IN/EMAIL'], ['GET', 'sign-out'],
    ] as const;
    for (const [method, path] of routes) {
      const body = method === 'GET' ? undefined : { currentPassword: PASSWORD, newPassword: 'another-password-123', name: 'x' };
      expect((await a.owner.request(method, `/api/auth/${path}`, body)).status, `${method} ${path}`).toBe(404);
    }
    expect((await new Client(app.url).signIn(a.email)).status).toBe(200);
    const session = await a.owner.request('GET', '/api/auth/get-session');
    expect(session.body.user.email).toBe(a.email);
    expect(session.body.session).not.toHaveProperty('authEpoch');
    expect((await a.owner.request('POST', '/api/auth/sign-out', {})).status).toBe(200);
  });
});
