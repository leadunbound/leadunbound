import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeWorkspace } from '@osp/database/purge-workspace';
import { createClient, withContext, type PrismaClient, type Tx } from '@osp/database';
import { AI_TASKS } from '@osp/shared';
import { urls } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

const ALGORITHM = 'rsa-oaep-256+aes-256-gcm';
const TABLES = ['ai_providers', 'ai_credentials', 'ai_task_routes', 'ai_settings'] as const;
const bytes = () => new Uint8Array(Buffer.from(`synthetic-${crypto.randomUUID()}`));

let app: App;
let db: PrismaClient;
let a: Tenant;
let b: Tenant;
let adminId: string;
let memberId: string;

beforeAll(async () => {
  app = await startApp();
  db = createClient(urls.app, { max: 4 });
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  adminId = (await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin')).userId;
  memberId = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).userId;
});
afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

const as = <T>(userId: string, workspaceId: string, fn: (tx: Tx) => Promise<T>) => withContext(db, { userId, workspaceId }, fn);

const provider = (userId = a.userId, workspaceId = a.workspaceId, kind = 'openai') =>
  as(userId, workspaceId, (tx) => tx.aiProvider.create({ data: { workspaceId, kind, displayName: `Provider ${kind}` }, select: { id: true } }));

async function configure(userId = a.userId, workspaceId = a.workspaceId) {
  const { id } = await provider(userId, workspaceId);
  await as(userId, workspaceId, async (tx) => {
    await tx.aiProvider.update({ where: { workspaceId_id: { workspaceId, id } }, data: { credentialVersion: 1 }, select: { id: true } });
    await tx.aiCredential.create({
      data: { workspaceId, providerId: id, ciphertext: bytes(), wrappedKey: bytes(), keyId: 'test-key', algorithm: ALGORITHM, version: 1 },
      select: { id: true },
    });
    await tx.aiTaskRoute.create({ data: { workspaceId, providerId: id, task: 'syntheticTest', model: 'synthetic-model' } });
    await tx.aiSettings.create({ data: { workspaceId } });
  });
  return id;
}

const count = async (table: (typeof TABLES)[number], workspaceId = a.workspaceId) =>
  Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE workspace_id = $1`, [workspaceId]))[0]!.n);

async function open(url: string, userId: string | null, workspaceId: string | null, level = 'READ COMMITTED') {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(`BEGIN ISOLATION LEVEL ${level}`);
  await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [workspaceId ?? '', userId ?? '']);
  return client;
}

async function attempt(url: string, sql: string, userId: string | null, workspaceId: string | null) {
  const client = await open(url, userId, workspaceId);
  try {
    const result = await client.query(sql);
    await client.query('COMMIT');
    return result.rowCount;
  } finally {
    await client.end();
  }
}

const insertProvider = (workspaceId: string, name = 'attempted') =>
  `INSERT INTO ai_providers (id, workspace_id, kind, display_name) VALUES (gen_random_uuid(), '${workspaceId}', 'ollama', '${name}')`;

const writes = (providerId: string, workspaceId: string) => [
  "UPDATE ai_providers SET display_name = 'changed'",
  'DELETE FROM ai_credentials',
  "UPDATE ai_task_routes SET model = 'changed'",
  'DELETE FROM ai_task_routes',
  'UPDATE ai_settings SET local_only = false',
  insertProvider(workspaceId),
  `INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ('${workspaceId}', 'draftReply', '${providerId}', 'changed')`,
  `INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version) VALUES (gen_random_uuid(), '${workspaceId}', '${providerId}', '\\x01', '\\x02', 'k', '${ALGORITHM}', 1)`,
  `INSERT INTO ai_settings (workspace_id) VALUES ('${workspaceId}')`,
];

const demote = async () =>
  expect((await a.owner.request('PATCH', `/api/v1/workspaces/${a.workspaceId}/members/${adminId}`, { role: 'member' })).status).toBe(200);
const remove = async () =>
  expect((await a.owner.request('DELETE', `/api/v1/workspaces/${a.workspaceId}/members/${adminId}`)).status).toBe(204);

const unchanged = async () => {
  expect(await admin('SELECT display_name, kind FROM ai_providers WHERE workspace_id = $1', [a.workspaceId])).toEqual([{ display_name: 'Provider openai', kind: 'openai' }]);
  expect(await admin('SELECT task, model FROM ai_task_routes WHERE workspace_id = $1', [a.workspaceId])).toEqual([{ task: 'syntheticTest', model: 'synthetic-model' }]);
  expect(await admin('SELECT local_only FROM ai_settings WHERE workspace_id = $1', [a.workspaceId])).toEqual([{ local_only: true }]);
  expect(await count('ai_credentials')).toBe(1);
};

describe('authorization', () => {
  it('lets owners and admins configure their workspace', async () => {
    await configure(adminId);
    await as(a.userId, a.workspaceId, async (tx) => {
      expect(await tx.aiProvider.updateMany({ data: { displayName: 'renamed' } })).toEqual({ count: 1 });
      expect(await tx.aiTaskRoute.updateMany({ data: { model: 'other' } })).toEqual({ count: 1 });
      expect(await tx.aiSettings.updateMany({ data: { localOnly: false } })).toEqual({ count: 1 });
      expect(await tx.aiCredential.deleteMany()).toEqual({ count: 1 });
      expect(await tx.aiTaskRoute.deleteMany()).toEqual({ count: 1 });
    });
  });

  it('gives members, outsiders and missing context nothing', async () => {
    const id = await configure();
    for (const [userId, workspaceId] of [[memberId, a.workspaceId], [b.userId, a.workspaceId], [a.userId, b.workspaceId], [a.userId, null], [null, a.workspaceId]] as const) {
      for (const table of TABLES) {
        expect(await attempt(urls.app, `SELECT workspace_id FROM ${table}`, userId, workspaceId), table).toBe(0);
      }
      for (const sql of writes(id, a.workspaceId)) {
        const outcome = await attempt(urls.app, sql, userId, workspaceId).then((rows) => rows ?? 0, (error: { code: string }) => error.code);
        expect([0, '42501'], sql).toContain(outcome);
      }
    }
    await unchanged();
  });

  it('keeps a manager of one workspace away from another populated workspace', async () => {
    await configure();
    const other = await configure(b.userId, b.workspaceId);
    for (const table of TABLES) {
      expect(await attempt(urls.app, `SELECT workspace_id FROM ${table}`, a.userId, a.workspaceId), table).toBe(1);
      expect(await attempt(urls.app, `SELECT workspace_id FROM ${table} WHERE workspace_id = '${b.workspaceId}'`, a.userId, a.workspaceId), table).toBe(0);
    }
    for (const sql of [
      `UPDATE ai_providers SET display_name = 'changed' WHERE workspace_id = '${b.workspaceId}'`,
      `DELETE FROM ai_credentials WHERE workspace_id = '${b.workspaceId}'`,
      `UPDATE ai_task_routes SET model = 'changed' WHERE workspace_id = '${b.workspaceId}'`,
      `DELETE FROM ai_task_routes WHERE workspace_id = '${b.workspaceId}'`,
      `UPDATE ai_settings SET local_only = false WHERE workspace_id = '${b.workspaceId}'`,
    ]) {
      expect(await attempt(urls.app, sql, a.userId, a.workspaceId), sql).toBe(0);
    }
    for (const sql of writes(other, b.workspaceId).filter((statement) => statement.startsWith('INSERT'))) {
      await expect(attempt(urls.app, sql, a.userId, a.workspaceId), sql).rejects.toMatchObject({ code: '42501' });
    }
    expect(await admin('SELECT display_name FROM ai_providers WHERE workspace_id = $1', [b.workspaceId])).toEqual([{ display_name: 'Provider openai' }]);
    for (const table of TABLES) expect(await count(table, b.workspaceId), table).toBe(1);
  });

  it('refuses a context set inside the writing statement', async () => {
    await configure();
    const sql = (workspaceId: string) =>
      `INSERT INTO ai_providers (id, workspace_id, kind, display_name) SELECT gen_random_uuid(), set_config('app.workspace_id', '${workspaceId}', true)::uuid, 'ollama', 'attempted'`;
    await expect(attempt(urls.app, sql(a.workspaceId), memberId, null)).rejects.toMatchObject({ code: '42501' });
    await expect(attempt(urls.app, sql(b.workspaceId), a.userId, a.workspaceId)).rejects.toMatchObject({ code: '42501' });
    await unchanged();
    expect(await count('ai_providers', b.workspaceId)).toBe(0);
  });
});

describe('authorization after a role change', () => {
  for (const [label, change] of [['demotion', demote], ['removal', remove]] as const) {
    it(`refuses reads and writes after ${label}`, async () => {
      const id = await configure(adminId);
      await change();
      for (const table of TABLES) {
        expect(await attempt(urls.app, `SELECT workspace_id FROM ${table}`, adminId, a.workspaceId), table).toBe(0);
      }
      for (const sql of writes(id, a.workspaceId)) {
        const outcome = await attempt(urls.app, sql, adminId, a.workspaceId).then((rows) => rows ?? 0, (error: { code: string }) => error.code);
        expect([0, '42501'], sql).toContain(outcome);
      }
      await unchanged();
    });

    for (const level of ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']) {
      it(`refuses every write from a ${level} transaction that began before ${label}`, async () => {
        const id = await configure(adminId);
        const prepared: { client: pg.Client; sql: string }[] = [];
        try {
          for (const sql of writes(id, a.workspaceId)) {
            const client = await open(urls.app, adminId, a.workspaceId, level);
            prepared.push({ client, sql });
            await client.query('SELECT 1 FROM ai_providers');
          }
          await change();
          for (const { client, sql } of prepared) {
            const outcome = await client.query(sql).then((result) => `wrote ${result.rowCount}`, (error: { code: string }) => error.code);
            expect(level === 'READ COMMITTED' ? ['wrote 0', '42501'] : ['40001'], sql).toContain(outcome);
          }
        } finally {
          await Promise.all(prepared.map(({ client }) => client.end()));
        }
        await unchanged();
      });
    }
  }

  for (const [level, code] of [['READ COMMITTED', '42501'], ['REPEATABLE READ', '40001'], ['SERIALIZABLE', '40001']] as const) {
    it(`refuses a ${level} write that names its workspace inside the statement after a demotion`, async () => {
      await configure(adminId);
      const client = await open(urls.app, adminId, null, level);
      try {
        await client.query('SELECT 1 FROM memberships');
        await demote();
        await expect(client.query(
          `INSERT INTO ai_providers (id, workspace_id, kind, display_name) SELECT gen_random_uuid(), set_config('app.workspace_id', '${a.workspaceId}', true)::uuid, 'ollama', 'attempted'`,
        )).rejects.toMatchObject({ code });
      } finally {
        await client.end();
      }
      await unchanged();
    });
  }

  it('holds a demotion until a write in progress commits', async () => {
    await configure(adminId);
    const writing = await open(urls.app, adminId, a.workspaceId);
    let demoted = false;
    try {
      await writing.query("UPDATE ai_providers SET display_name = 'in progress'");
      const writer = (await writing.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const demotion = demote().then(() => { demoted = true; });
      let waiting: unknown[] = [];
      for (let i = 0; i < 200 && !waiting.length; i++) {
        waiting = await admin("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND usename = 'osp_app' AND query LIKE '%memberships%' AND $1 = ANY (pg_blocking_pids(pid))", [writer]);
        if (!waiting.length) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting.length).toBeGreaterThan(0);
      expect(demoted).toBe(false);
      await writing.query('COMMIT');
      await demotion;
    } finally {
      await writing.end();
    }
    expect(await attempt(urls.app, "UPDATE ai_providers SET display_name = 'after'", adminId, a.workspaceId)).toBe(0);
  });
});

describe('columns and roles', () => {
  it('lets the API write ciphertext and never read it', async () => {
    await configure();
    for (const sql of [
      'SELECT ciphertext FROM ai_credentials',
      'SELECT wrapped_key FROM ai_credentials',
      'SELECT * FROM ai_credentials',
      'SELECT id FROM ai_credentials WHERE ciphertext IS NOT NULL',
      'SELECT md5(c::text) FROM ai_credentials c',
      'DELETE FROM ai_credentials RETURNING ciphertext',
      "UPDATE ai_credentials SET key_id = 'x'",
    ]) {
      await expect(attempt(urls.app, sql, a.userId, a.workspaceId), sql).rejects.toMatchObject({ code: '42501' });
    }
    expect(await as(a.userId, a.workspaceId, (tx) => tx.aiCredential.findMany({ select: { keyId: true } }))).toEqual([{ keyId: 'test-key' }]);
  });

  it('keeps validation and deletion of providers and settings away from the API', async () => {
    await configure();
    for (const sql of [
      'UPDATE ai_providers SET validated_live_at = now()',
      "UPDATE ai_providers SET kind = 'ollama'",
      `UPDATE ai_providers SET workspace_id = '${b.workspaceId}'`,
      `INSERT INTO ai_providers (id, workspace_id, kind, display_name, enabled) VALUES (gen_random_uuid(), '${a.workspaceId}', 'ollama', 'x', true)`,
      'DELETE FROM ai_providers',
      'DELETE FROM ai_settings',
    ]) {
      await expect(attempt(urls.app, sql, a.userId, a.workspaceId), sql).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('gives the worker no access at any isolation level', async () => {
    await configure();
    for (const table of TABLES) {
      const [privilege] = await admin(
        "SELECT has_table_privilege('osp_worker', $1, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS on_table, has_any_column_privilege('osp_worker', $1, 'SELECT,INSERT,UPDATE') AS on_column",
        [table],
      );
      expect(privilege, table).toEqual({ on_table: false, on_column: false });
      for (const level of ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']) {
        const client = await open(urls.worker, null, a.workspaceId, level);
        try {
          await expect(client.query(`SELECT 1 FROM ${table}`), `${level} ${table}`).rejects.toMatchObject({ code: '42501' });
        } finally {
          await client.end();
        }
      }
    }
  });
});

describe('constraints and defaults', () => {
  it('starts disabled and local only with the approved limits', async () => {
    await configure();
    expect(await admin('SELECT enabled, validated_live_at FROM ai_providers')).toEqual([{ enabled: false, validated_live_at: null }]);
    expect(await admin('SELECT * FROM ai_settings')).toEqual([{
      workspace_id: a.workspaceId, local_only: true, daily_requests: 500, daily_tokens: 1000000, concurrency: 2,
      input_retention_days: 7, output_retention_days: 7, metadata_retention_days: 30, usage_retention_days: 90, no_history: false,
    }]);
  });

  it('accepts only the approved providers, tasks, ranges and credential algorithm', async () => {
    const id = await configure();
    for (const kind of ['openai', 'anthropic', 'openrouter', 'xai', 'ollama', 'openai_compatible']) {
      await expect(provider(a.userId, a.workspaceId, kind), kind).resolves.toBeTruthy();
    }
    for (const task of AI_TASKS.filter((name) => name !== 'syntheticTest')) {
      await as(a.userId, a.workspaceId, (tx) => tx.aiTaskRoute.create({ data: { workspaceId: a.workspaceId, providerId: id, task, model: 'm' } }));
    }
    const owner = (sql: string) => admin(sql);
    for (const sql of [
      insertProvider(a.workspaceId).replace("'ollama'", "'codex_cli'"),
      "UPDATE ai_credentials SET algorithm = 'synthetic'",
      'UPDATE ai_credentials SET version = 0',
      "UPDATE ai_credentials SET hint = 'abcde'",
      "UPDATE ai_task_routes SET task = 'sendEmail'",
      "UPDATE ai_settings SET input_retention_days = 31",
      "UPDATE ai_settings SET metadata_retention_days = 6",
      "UPDATE ai_settings SET usage_retention_days = 29",
      "UPDATE ai_settings SET concurrency = 0",
    ]) {
      await expect(owner(sql), sql).rejects.toMatchObject({ code: '23514' });
    }
    await expect(as(a.userId, a.workspaceId, (tx) => tx.aiCredential.create({
      data: { workspaceId: a.workspaceId, providerId: id, ciphertext: bytes(), wrappedKey: bytes(), keyId: 'k', algorithm: ALGORITHM, version: 1 },
      select: { id: true },
    }))).rejects.toMatchObject({ code: 'P2002' });
  });

  it('refuses references across workspaces, even for the table owner', async () => {
    await configure();
    const other = await configure(b.userId, b.workspaceId);
    await expect(admin(`UPDATE ai_credentials SET provider_id = '${other}' WHERE workspace_id = $1`, [a.workspaceId])).rejects.toMatchObject({ code: '23503' });
    await expect(admin(`UPDATE ai_task_routes SET provider_id = '${other}' WHERE workspace_id = $1`, [a.workspaceId])).rejects.toMatchObject({ code: '23503' });
  });

  it('removes configuration with its workspace and no other', async () => {
    await configure();
    await a.owner.request('POST', '/api/v1/workspaces', { name: 'Second' });
    await configure(b.userId, b.workspaceId);
    await purgeWorkspace(urls.migrator, { workspaceId: a.workspaceId, operator: 'drill', reason: 'DEMO test', confirm: 'Tenant A' });
    for (const table of TABLES) {
      expect(await count(table), table).toBe(0);
      expect(await count(table, b.workspaceId), table).toBe(1);
    }
  });

  it('keeps tasks, content and usage in their own tables', async () => {
    expect(await admin("SELECT tablename FROM pg_tables WHERE tablename LIKE 'ai\\_%' ORDER BY 1")).toEqual(
      [...TABLES, 'ai_task_outbox', 'ai_task_payloads', 'ai_tasks', 'ai_usage_daily'].sort().map((tablename) => ({ tablename })));
  });
});
