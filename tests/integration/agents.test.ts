/** SF-17: agent lifecycle, runs and scheduling, against a fake TED. Synthetic records only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let server: Server;
/** The queries the fake TED was asked. A query starting `fail` is answered 500; `hold` waits for release(). */
let asked: string[] = [];
let held: Array<() => void> = [];
let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  app = await startApp(false, [], undefined, undefined, true);
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.url === '/robots.txt') return void response.writeHead(404).end();
      const { query } = JSON.parse(body) as { query: string };
      asked.push(query);
      const answer = () => {
        if (query.startsWith('fail')) return void response.writeHead(500).end();
        const notice = { 'publication-number': `${900000 + query.length}-2026`, 'notice-title': { eng: `Tender ${query}` }, 'publication-date': `${day(3)}+01:00`, 'buyer-country': ['DEU'] };
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ notices: [notice], totalNoticeCount: 1, timedOut: false }));
      };
      if (query.startsWith('hold')) held.push(answer);
      else answer();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  await reset();
  [asked, held] = [[], []];
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
});
afterEach(async () => {
  for (const release of held) release();
  await worker?.queue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  await app.close();
  server.closeAllConnections();
  server.close();
});

const start = async () => {
  const ted = {
    url: 'http://api.ted.example.test/v3/notices/search',
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    dial: () => ({ address: '127.0.0.1', port: (server.address() as AddressInfo).port }),
  };
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `agents-${process.pid}-${Date.now()}`, pollMs: 50, ted });
};

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);

async function source(name = 'TED', kind = 'ted') {
  const id = (await call('POST', '/sources', { name, kind })).body.id as string;
  if (kind === 'ted') {
    expect((await call('PUT', `/sources/${id}/review`, { reviewedOn: day(1), termsUrl: 'https://terms.example.test/ted' })).status).toBe(200);
    expect((await call('PATCH', `/sources/${id}`, { enabled: true })).status).toBe(200);
  }
  return id;
}
const icp = async () =>
  (await call('POST', '/icps', { name: 'ICP', criteria: { titles: [], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } })).body.id as string;
async function agent(sources: Array<{ sourceId: string; query?: string }>, more: Record<string, unknown> = {}) {
  const response = await call('POST', '/agents', { name: 'Synthetic agent', icpId: await icp(), sources, ...more });
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body.id as string;
}
const view = async (id: string) => (await call('GET', `/agents/${id}`)).body;
const act = (id: string, action: 'run' | 'pause' | 'resume', body?: unknown, client?: Client) => call('POST', `/agents/${id}/${action}`, body, client);
async function until<T>(what: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await what();
  for (let attempt = 0; attempt < 100 && !done(value); attempt++) {
    await new Promise((wait) => setTimeout(wait, 100));
    value = await what();
  }
  expect(done(value), JSON.stringify(value)).toBe(true);
  return value;
}
const settled = (id: string) => until(() => view(id), (body) => !['queued', 'running'].includes(body.runs[0]?.status));
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);

describe('creating an agent', () => {
  it('saves a draft step by step and says why it cannot run', async () => {
    const created = await call('POST', '/agents', { name: 'Draft' }, member);
    expect([created.status, created.body.status, created.body.blockedReason, created.body.nextRun]).toEqual([201, 'draft', 'no_icp', 'manual only']);
    const id = created.body.id as string;
    const patch = async (body: unknown) => (await call('PATCH', `/agents/${id}`, body, member)).body.blockedReason;
    expect(await patch({ icpId: await icp(), objective: 'Find synthetic tenders' })).toBe('no_sources');
    const manual = await source('By hand', 'manual');
    expect(await patch({ sources: [{ sourceId: manual }] })).toBe('no_fetchable_source');
    const ted = await source();
    expect(await patch({ sources: [{ sourceId: ted }] })).toBe('no_query');
    expect(await patch({ sources: [{ sourceId: ted, query: 'pumps' }] })).toBe(null);
    expect((await act(id, 'run', undefined, member)).status).toBe(403);
    expect((await view(id)).status).toBe('draft');
  });

  it('keeps sources and ICPs inside the workspace and refuses bad input', async () => {
    const ted = await source();
    const id = await agent([{ sourceId: ted, query: 'pumps' }]);
    for (const body of [{}, { name: '' }, { intervalHours: 0 }, { intervalHours: 200 }, { sources: [{ sourceId: ted }, { sourceId: ted }] }, { status: 'running' }]) {
      expect((await call('PATCH', `/agents/${id}`, body)).status, JSON.stringify(body)).toBe(422);
    }
    const manual = await source('By hand', 'manual');
    expect((await call('PATCH', `/agents/${id}`, { sources: [{ sourceId: manual, query: 'x' }] })).status).toBe(422);
    const other = `${base(b)}/agents`;
    expect((await b.owner.request('GET', `${other}/${id}`)).status).toBe(404);
    expect((await b.owner.request('POST', `${other}/${id}/run`)).status).toBe(404);
    expect((await b.owner.request('POST', other, { name: 'x', sources: [{ sourceId: ted, query: 'x' }] })).status).toBe(404);
    expect((await b.owner.request('POST', other, { name: 'x', icpId: (await view(id)).icp.id })).status).toBe(404);
    expect((await b.owner.request('GET', other)).body.items).toEqual([]);
    expect(await count('agents')).toBe(1);
  });
});

describe('a run', () => {
  it('fetches each source, records the success and stores signals only', async () => {
    const id = await agent([{ sourceId: await source(), query: 'pumps' }, { sourceId: await source('Second'), query: 'valves!' }]);
    await start();
    expect((await act(id, 'run')).status).toBe(202);
    const done = await settled(id);
    expect(done).toMatchObject({ status: 'running', nextRun: 'manual only', lastError: null, lastSuccessAt: expect.any(String) });
    expect(done.runs[0]).toMatchObject({ trigger: 'manual', status: 'succeeded' });
    expect(done.runs[0].fetches.map((fetch: { status: string }) => fetch.status)).toEqual(['succeeded', 'succeeded']);
    expect(asked.sort()).toEqual(['pumps', 'valves!']);
    expect(await count('signals')).toBe(2);
    expect(await count('companies')).toBe(0);
  });

  it('that fails stops the agent; resume needs acknowledgement and repeats only what did not finish', async () => {
    const [good, bad] = [await source(), await source('Second')];
    const id = await agent([{ sourceId: good, query: 'pumps' }, { sourceId: bad, query: 'fail' }], { intervalHours: 24 });
    await start();
    await act(id, 'run');
    const failed = await settled(id);
    expect(failed).toMatchObject({ status: 'failed', nextRun: null, lastError: { code: 'http_status' }, lastSuccessAt: null });
    expect(failed.sources.find((entry: { sourceId: string }) => entry.sourceId === bad).lastRun).toMatchObject({ status: 'failed', error: 'http_status' });
    expect((await act(id, 'run')).body.error.code).toBe('resume_required');
    expect((await act(id, 'resume')).body.error.code).toBe('acknowledgement_required');
    await call('PATCH', `/agents/${id}`, { sources: [{ sourceId: good, query: 'pumps' }, { sourceId: bad, query: 'seals' }] });
    asked = [];
    expect((await act(id, 'resume', { acknowledge: true })).status).toBe(200);
    const resumed = await settled(id);
    expect(resumed).toMatchObject({ status: 'running', lastError: null });
    expect(resumed.runs[0]).toMatchObject({ trigger: 'resume', status: 'succeeded' });
    expect(asked).toEqual(['seals']);
  });

  it('paused while running stores nothing more, and resume finishes it', async () => {
    const id = await agent([{ sourceId: await source(), query: 'hold pumps' }]);
    await start();
    await act(id, 'run');
    await until(async () => held.length, (length) => length === 1);
    expect((await act(id, 'run')).body.error.code).toBe('run_in_progress');
    expect((await call('PATCH', `/agents/${id}`, { name: 'Other' })).body.error.code).toBe('agent_running');
    const paused = await act(id, 'pause', undefined, member);
    expect([paused.status, paused.body.status]).toEqual([200, 'paused']);
    held.pop()!();
    const stopped = await until(() => view(id), (body) => body.runs[0].fetches[0].status === 'failed');
    expect([stopped.runs[0].status, stopped.runs[0].fetches[0].error]).toEqual(['cancelled', 'run_cancelled']);
    expect(await count('signals')).toBe(0);
    await act(id, 'resume');
    await until(async () => held.length, (length) => length === 1);
    held.pop()!();
    expect((await settled(id)).runs[0]).toMatchObject({ trigger: 'resume', status: 'succeeded' });
    expect(await count('signals')).toBe(1);
  });

  it('past its time limit is not requested by a fetch redelivered before the run is ended', async () => {
    const id = await agent([{ sourceId: await source(), query: 'pumps' }]);
    await act(id, 'run');
    await admin("UPDATE agent_runs SET created_at = now() - interval '11 minutes'");
    // Scheduling passes over a locked workspace, so the fetch is certain to reach the worker first.
    const lock = new pg.Client({ connectionString: urls.admin });
    await lock.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await start();
      await until(async () => (await admin<{ status: string }>('SELECT status FROM jobs'))[0]!.status, (status) => status === 'failed');
      expect(asked).toEqual([]);
    } finally {
      await lock.end();
    }
    expect(await settled(id)).toMatchObject({ status: 'failed', lastError: { code: 'time_limit' } });
  });

  it('past its time limit fails, also when no worker finished it, and is not requested afterwards', async () => {
    const id = await agent([{ sourceId: await source(), query: 'pumps' }]);
    await act(id, 'run');
    // As a killed worker leaves it.
    await admin("UPDATE jobs SET status = 'running'");
    await admin("UPDATE agent_runs SET status = 'running', created_at = now() - interval '11 minutes'");
    await start();
    const failed = await settled(id);
    expect(failed).toMatchObject({ status: 'failed', lastError: { code: 'time_limit' } });
    expect(failed.runs[0].fetches[0]).toMatchObject({ status: 'failed', error: 'time_limit' });
    await new Promise((wait) => setTimeout(wait, 500));
    expect(asked).toEqual([]);
  });

  it('past its time limit records that reason on a fetch refused while the run was being ended', async () => {
    const id = await agent([{ sourceId: await source(), query: 'pumps' }]);
    await act(id, 'run');
    await admin("UPDATE jobs SET status = 'running'");
    await admin("UPDATE agent_runs SET status = 'running', created_at = now() - interval '11 minutes'");
    // As the worker refuses it: the failure is written but not yet committed when the run is ended.
    const fetch = new pg.Client({ connectionString: urls.admin });
    const settle = new pg.Client({ connectionString: urls.worker });
    await Promise.all([fetch.connect(), settle.connect()]);
    try {
      await fetch.query('BEGIN');
      await fetch.query("UPDATE jobs SET status = 'failed', error = 'run_cancelled'");
      const ended = settle.query('SELECT agent_settle_runs()');
      await until(
        async () => (await admin<{ n: string }>("SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%agent_settle_runs%'"))[0]!.n,
        (n) => n === '1',
      );
      await fetch.query('COMMIT');
      await ended;
    } finally {
      await Promise.all([fetch.end(), settle.end()]);
    }
    const failed = await view(id);
    expect([failed.lastError.code, failed.runs[0].fetches[0].error]).toEqual(['time_limit', 'time_limit']);
  });

  it('is refused when a source is gated or the daily limit is reached', async () => {
    const ted = await source();
    const id = await agent([{ sourceId: ted, query: 'pumps' }]);
    await call('PATCH', `/sources/${ted}`, { enabled: false });
    expect((await view(id)).blockedReason).toBe('not_enabled');
    expect((await act(id, 'run')).body.error.code).toBe('not_enabled');
    await call('PATCH', `/sources/${ted}`, { enabled: true });
    await admin(`INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, created_by_id, updated_at)
      SELECT gen_random_uuid(), '${a.workspaceId}', 'ted.fetch', 'succeeded', 'seed-' || n, 'x', now() FROM generate_series(1, 100) n`);
    expect((await view(id)).blockedReason).toBe('daily_limit_reached');
    expect((await act(id, 'run')).body.error.code).toBe('daily_limit_reached');
    expect((await call('POST', `/sources/${ted}/fetch`, { query: 'x' })).body.error.code).toBe('daily_limit_reached');
    expect(await count('agent_runs')).toBe(0);
  });
});

describe('scheduled runs', () => {
  const due = () => admin("UPDATE agents SET next_run_at = now() - interval '1 minute'");
  async function scheduled(query = 'pumps') {
    const id = await agent([{ sourceId: await source(), query }], { intervalHours: 6 });
    await start();
    await act(id, 'run');
    await settled(id);
    return id;
  }

  it('run when due, on their interval, and not while paused', async () => {
    const id = await scheduled();
    expect(Date.parse((await view(id)).nextRun)).toBeGreaterThan(Date.now() + 5 * 3_600_000);
    await due();
    const again = await until(() => view(id), (body) => body.runs.length === 2 && body.runs[0].status === 'succeeded');
    expect(again.runs[0].trigger).toBe('schedule');
    expect(Date.parse(again.nextRun)).toBeGreaterThan(Date.now() + 5 * 3_600_000);
    await act(id, 'pause');
    await due();
    await new Promise((wait) => setTimeout(wait, 500));
    expect((await view(id)).runs).toHaveLength(2);
  });

  it('recheck the role of who started them', async () => {
    const starter = (await addMember(app, a.owner, a.workspaceId, 'starter@example.test', 'admin')).client;
    const id = await agent([{ sourceId: await source(), query: 'pumps' }], { intervalHours: 6 });
    await start();
    expect((await act(id, 'run', undefined, starter)).status).toBe(202);
    await settled(id);
    await admin("UPDATE memberships SET role = 'member' WHERE user_id = (SELECT activated_by_id FROM agents)");
    await due();
    expect(await until(() => view(id), (body) => body.status === 'failed')).toMatchObject({ lastError: { code: 'permission_lost' } });
    expect(await count('agent_runs')).toBe(1);
  });

  it('recheck the source gate', async () => {
    const id = await scheduled();
    await admin('UPDATE signal_sources SET enabled = false');
    await due();
    expect(await until(() => view(id), (body) => body.status === 'failed')).toMatchObject({ lastError: { code: 'no_fetchable_source' } });
    expect(await count('agent_runs')).toBe(1);
  });
});

describe('the database', () => {
  it('keeps members from setting an agent running and the worker from creating jobs', async () => {
    const id = await agent([{ sourceId: await source(), query: 'pumps' }]);
    const user = (await admin<{ id: string }>("SELECT id FROM users WHERE email = 'm@example.test'"))[0]!.id;
    const client = new pg.Client({ connectionString: urls.app });
    const runner = new pg.Client({ connectionString: urls.worker });
    await client.connect();
    await runner.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [user, a.workspaceId]);
      await expect(client.query(`UPDATE agents SET status = 'running' WHERE id = '${id}'`)).rejects.toThrow('row-level security');
      await expect(runner.query('INSERT INTO jobs (id) VALUES (gen_random_uuid())')).rejects.toThrow('permission denied');
      await expect(runner.query('SELECT * FROM agents')).rejects.toThrow('permission denied');
    } finally {
      await client.end();
      await runner.end();
    }
  });
});
