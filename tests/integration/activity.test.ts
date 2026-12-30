/** SF-07: the private activity feed, a read model over audit_logs, jobs and agent_runs. Synthetic records only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let adminUser: { client: Client; userId: string };
let member: { client: Client; userId: string };

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  adminUser = await addMember(app, a.owner, a.workspaceId, 'admin@example.test', 'admin');
  member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
interface Entry {
  id: string;
  at: string;
  type: string;
  actorId: string | null;
  entity: { type: string; id: string; removed: boolean };
  status?: string;
  trigger?: string;
}
async function feed(client: Client = a.owner, query = '', tenant = a) {
  const response = await client.request('GET', `${base(tenant)}/activity${query}`);
  expect([response.status, response.body.error?.message]).toEqual([200, undefined]);
  return response.body as { items: Entry[]; nextCursor: string | null };
}
const types = async (client: Client = a.owner) => (await feed(client, '?limit=100')).items.map((item) => item.type);

async function make(path: string, body: unknown, tenant = a) {
  const response = await tenant.owner.request('POST', `${base(tenant)}${path}`, body);
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body.id as string;
}
const source = (kind = 'manual') => make('/sources', { name: `Synthetic ${kind}`, kind });
const signal = (sourceId: string, title = 'Synthetic notice') => make('/signals', { sourceId, title, url: `https://news.example.test/${encodeURIComponent(title)}` });

const SECRET = 'SEEDED-SECRET-must-never-appear';
/** A job as the worker leaves it, with everything that must not be read into the feed. */
async function job(type: string, status = 'failed', tenant = a, agentRunId: string | null = null) {
  const id = crypto.randomUUID();
  await admin(
    `INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, result, input, error, created_by_id, agent_run_id, updated_at)
     VALUES ($1, $2, $3, $4, $9, $5, $5, $6, $7, $8, now())`,
    [id, tenant.workspaceId, type, status, JSON.stringify({ note: SECRET }), SECRET, tenant.userId, agentRunId, crypto.randomUUID()],
  );
  return id;
}
async function run(agentId: string, trigger = 'manual', status = 'failed') {
  const id = crypto.randomUUID();
  await admin(`INSERT INTO agent_runs (id, workspace_id, agent_id, "trigger", status, error) VALUES ($1, $2, $3, $4, $5, $6)`, [id, a.workspaceId, agentId, trigger, status, SECRET]);
  return id;
}

describe('what the feed holds', () => {
  it('shows recorded actions once, newest first, with who and what', async () => {
    const sourceId = await source();
    const signalId = await signal(sourceId);
    const items = (await feed(a.owner, '?limit=100')).items;
    const created = items.filter((item) => item.type === 'signal.created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorId: a.userId, entity: { type: 'signal', id: signalId, removed: false } });
    expect(items.map((item) => item.at)).toEqual([...items.map((item) => item.at)].sort().reverse());
    expect(items.map((item) => item.type)).toContain('source.created');
  });

  it('shows a run as one entry, not also as its request and its jobs', async () => {
    const agentId = await make('/agents', { name: 'Synthetic agent' });
    const runId = await run(agentId);
    await job('ted.fetch', 'failed', a, runId);
    await admin(`INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id) VALUES (gen_random_uuid(), $1, $2, 'agent.run_requested', 'agent', $3)`, [a.workspaceId, a.userId, agentId]);
    // Everything about this agent, apart from its creation.
    const items = (await feed(a.owner, `?limit=100`)).items.filter((item) => item.entity.id === agentId && item.type !== 'agent.created');
    expect(items.map((item) => item.type)).toEqual(['agent.run']);
    expect((await types()).some((type) => type === 'source.fetch')).toBe(false);
    expect(items[0]).toMatchObject({ id: runId, type: 'agent.run', status: 'failed', trigger: 'manual', actorId: a.userId, entity: { type: 'agent', id: agentId } });
  });

  it('gives a scheduled run no actor', async () => {
    const agentId = await make('/agents', { name: 'Synthetic agent' });
    const runId = await run(agentId, 'schedule', 'succeeded');
    await job('rss.fetch', 'succeeded', a, runId);
    expect((await feed()).items.find((item) => item.id === runId)).toMatchObject({ trigger: 'schedule', actorId: null, status: 'succeeded' });
  });

  it('takes only type, status, ids and times from jobs and runs', async () => {
    const agentId = await make('/agents', { name: 'Synthetic agent' });
    await run(agentId);
    const fetch = await job('ted.fetch');
    const read = await job('knowledge.fetch', 'succeeded');
    await job('demo.count-members', 'succeeded');
    await admin(`INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id) VALUES (gen_random_uuid(), $1, $2, 'knowledge.fetch_requested', 'job', $3)`, [a.workspaceId, a.userId, read]);
    const body = await feed(a.owner, '?limit=100');
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(body.items.find((item) => item.id === fetch)).toMatchObject({ type: 'source.fetch', status: 'failed', actorId: a.userId, entity: { type: 'job', id: fetch } });
    expect(body.items.filter((item) => item.entity.id === read).map((item) => item.type)).toEqual(['website.read']);
    expect(body.items.some((item) => item.type.startsWith('demo'))).toBe(false);
  });

  it('shows a deleted target as removed', async () => {
    const sourceId = await source();
    const signalId = await signal(sourceId);
    expect((await a.owner.request('DELETE', `${base()}/signals/${signalId}`)).status).toBe(204);
    const about = (await feed(a.owner, `?entityType=signal&entityId=${signalId}`)).items;
    expect(about.map((item) => [item.type, item.entity.removed])).toEqual([
      ['signal.deleted', true],
      ['signal.created', true],
    ]);
  });
});

describe('who sees what', () => {
  it('shows a member agent, discovery and lead events only', async () => {
    const sourceId = await source();
    const ted = await source('ted');
    await signal(sourceId);
    await make('/agents', { name: 'Synthetic agent' });
    await make('/suppressions', { kind: 'domain', value: 'blocked.example.test' });
    await job('ted.fetch');
    await job('knowledge.fetch');
    expect((await a.owner.request('PATCH', `${base()}/sources/${ted}`, { enabled: false })).status).toBe(200);
    const seen = new Set(await types(member.client));
    expect([...seen].sort()).toEqual(['agent.created', 'signal.created', 'source.fetch']);
    const all = new Set(await types(adminUser.client));
    for (const type of ['source.created', 'suppression.added', 'invitation.created', 'invitation.accepted', 'website.read']) expect(all).toContain(type);
  });

  it('does not let a filter reach past the role', async () => {
    await source();
    expect((await feed(member.client, '?type=invitation.created')).items).toEqual([]);
    expect((await feed(member.client, `?actorId=${a.userId}`)).items).toEqual([]);
  });

  it('reads the role again after a demotion', async () => {
    await source();
    expect(await types(adminUser.client)).toContain('source.created');
    expect((await a.owner.request('PATCH', `${base()}/members/${adminUser.userId}`, { role: 'member' })).status).toBe(200);
    expect(await types(adminUser.client)).not.toContain('source.created');
  });

  it('keeps workspaces apart and needs a session', async () => {
    await source();
    await job('ted.fetch');
    expect((await b.owner.request('GET', `${base()}/activity`)).status).toBe(404);
    expect((await feed(b.owner, '?limit=100', b)).items.map((item) => item.type)).not.toContain('source.created');
    expect((await feed(b.owner, '?limit=100', b)).items.map((item) => item.type)).not.toContain('source.fetch');
    const anonymous = await fetch(`${app.url}${base()}/activity`);
    expect(anonymous.status).toBe(401);
  });
});

describe('paging and filters', () => {
  it('pages through every entry once, across the three records', async () => {
    const sourceId = await source();
    for (const title of ['one', 'two', 'three']) await signal(sourceId, title);
    const agentId = await make('/agents', { name: 'Synthetic agent' });
    await run(agentId);
    await job('ted.fetch');
    const all = (await feed(a.owner, '?limit=100')).items.map((item) => item.id);
    const paged: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: { items: Entry[]; nextCursor: string | null } = await feed(a.owner, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(all);
    expect(new Set(all).size).toBe(all.length);
  });

  it('filters by type, actor, entity and date', async () => {
    const sourceId = await source();
    await signal(sourceId);
    await job('ted.fetch');
    expect((await feed(a.owner, '?type=source.fetch')).items.map((item) => item.type)).toEqual(['source.fetch']);
    expect((await feed(a.owner, `?actorId=${member.userId}&limit=100`)).items.every((item) => item.actorId === member.userId)).toBe(true);
    expect((await feed(a.owner, '?entityType=signal_source')).items.map((item) => item.type)).toEqual(['source.created']);
    expect((await feed(a.owner, '?from=2999-01-01')).items).toEqual([]);
    expect((await feed(a.owner, '?to=2000-01-01')).items).toEqual([]);
    expect((await feed(a.owner, `?to=${new Date().toISOString().slice(0, 10)}`)).items.length).toBeGreaterThan(0);
  });

  it('looks back 90 days, whatever is asked, and deletes nothing', async () => {
    const agentId = await make('/agents', { name: 'Synthetic agent' });
    const old = await run(agentId);
    const oldJob = await job('ted.fetch');
    const recent = await job('ted.fetch');
    for (const [table, id] of [['agent_runs', old], ['jobs', oldJob]]) await admin(`UPDATE ${table} SET created_at = now() - interval '91 days' WHERE id = $1`, [id]);
    await admin(`UPDATE jobs SET created_at = now() - interval '89 days' WHERE id = $1`, [recent]);
    await admin(`UPDATE audit_logs SET created_at = now() - interval '91 days' WHERE action = 'agent.created'`);
    const records = async () => Number((await admin<{ n: string }>(`SELECT (SELECT count(*) FROM audit_logs) + (SELECT count(*) FROM jobs) + (SELECT count(*) FROM agent_runs) AS n`))[0]!.n);
    const before = await records();
    for (const query of ['?limit=100', '?limit=100&from=2000-01-01']) {
      const items = (await feed(a.owner, query)).items;
      expect(items.map((item) => item.id), query).toContain(recent);
      for (const id of [old, oldJob]) expect(items.map((item) => item.id), query).not.toContain(id);
      expect(items.map((item) => item.type), query).not.toContain('agent.created');
    }
    expect(await records()).toBe(before);
  });

  it('refuses what it does not know', async () => {
    for (const query of ['?cursor=nonsense', '?limit=0', '?limit=101', '?workspaceId=x', '?actorId=nobody', '?type=']) {
      expect((await a.owner.request('GET', `${base()}/activity${query}`)).status, query).toBe(422);
    }
  });
});
