/** PG-16: RSS and Atom ingestion against a fake server. Synthetic feeds only; nothing here can reach a publisher. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

const FEED = 'http://news.example.test/feed.xml';
let server: Server;
let requests: string[] = [];
let robots: string | null = null;
let answer: { status: number; type: string; body: string };
let app: App;
let live: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const day = (ago: number) => daysAgo(ago).toISOString().slice(0, 10);
const item = (id: string, title: string, more = '') =>
  `<item><title>${title}</title><link>http://news.example.test/${id}</link><guid isPermaLink="false">${id}</guid><pubDate>${daysAgo(3).toUTCString()}</pubDate>${more}</item>`;
const respond = (...items: string[]) => {
  answer = { status: 200, type: 'application/rss+xml', body: `<rss version="2.0"><channel><title>Synthetic</title>${items.join('')}</channel></rss>` };
};

beforeAll(async () => {
  app = await startApp();
  live = await startApp(false, [], undefined, undefined, true, undefined, true);
  server = createServer((request, response) => {
    if (request.url === '/robots.txt') {
      return void (robots === null ? response.writeHead(404).end() : response.writeHead(200, { 'content-type': 'text/plain' }).end(robots));
    }
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(answer.status, { 'content-type': answer.type }).end(answer.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  await reset();
  [requests, robots] = [[], null];
  respond();
  a = await setupOwner(live);
  b = await createTenantB(live);
  member = (await addMember(live, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
});
afterEach(async () => {
  await worker?.queue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  await app.close();
  await live.close();
  server.closeAllConnections();
  server.close();
});

const fake = () => ({
  resolve: async () => [{ address: '93.184.216.34', family: 4 }],
  dial: () => ({ address: '127.0.0.1', port: (server.address() as AddressInfo).port }),
});
const start = async (rss: ReturnType<typeof fake> | null = fake()) => {
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `rss-${process.pid}-${Date.now()}`, pollMs: 50, rss: rss ?? undefined });
};

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
async function enable(id: string, tenant = a) {
  const at = `${base(tenant)}/sources/${id}`;
  expect((await tenant.owner.request('PUT', `${at}/review`, { reviewedOn: day(1), termsUrl: 'https://terms.example.test/feed' })).status).toBe(200);
  expect((await tenant.owner.request('PATCH', at, { enabled: true })).status).toBe(200);
}
async function source(more: Record<string, unknown> = { url: FEED }, reviewed = true, tenant = a) {
  const response = await tenant.owner.request('POST', `${base(tenant)}/sources`, { name: 'Synthetic feed', kind: 'rss', ...more });
  expect(response.status).toBe(201);
  if (reviewed) await enable(response.body.id, tenant);
  return response.body.id as string;
}
const view = async (id: string) => (await call('GET', `/sources/${id}`)).body;
async function until<T>(what: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await what();
    if (done(value)) return value;
    await new Promise((wait) => setTimeout(wait, 100));
  }
  throw new Error('timed out');
}
async function fetched(id: string) {
  const response = await call('POST', `/sources/${id}/fetch`, {});
  expect([response.status, response.body.error?.message]).toEqual([202, undefined]);
  return until(async () => (await call('GET', `/jobs/${response.body.id}`)).body, (job) => ['succeeded', 'failed'].includes(job.status));
}
const signals = async (tenant = a) => (await tenant.owner.request('GET', `${base(tenant)}/signals?limit=100`)).body.items as Array<{ id: string; title: string } & Record<string, unknown>>;
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);

describe('RSS while live use is disabled', () => {
  it('refuses a fetch and says why, even for a reviewed and enabled source', async () => {
    const id = await source();
    const disabled = new (a.owner.constructor as new (url: string) => Client)(app.url);
    await disabled.signIn(a.email);
    expect((await disabled.request('GET', `${base()}/sources/${id}`)).body.blockedReason).toBe('live_use_disabled');
    const response = await disabled.request('POST', `${base()}/sources/${id}/fetch`, {});
    expect([response.status, response.body.error.code]).toEqual([409, 'source_disabled']);
    expect(await count('jobs')).toBe(0);
  });

  it('makes the worker fail a queued fetch without a request', async () => {
    const id = await source();
    await start(null);
    expect(await fetched(id)).toMatchObject({ status: 'failed', error: 'source_disabled' });
    expect(requests).toEqual([]);
  });
});

describe('an RSS source', () => {
  it('is blocked until reviewed, enabled and given a feed address', async () => {
    const unreviewed = await source({ url: FEED }, false);
    expect((await view(unreviewed)).blockedReason).toBe('terms_review_missing');
    const refused = await call('POST', `/sources/${unreviewed}/fetch`, {});
    expect([refused.status, refused.body.error.code]).toEqual([409, 'source_not_enabled']);

    const addressless = await source({});
    expect((await view(addressless)).blockedReason).toBe('no_feed_address');
    const none = await call('POST', `/sources/${addressless}/fetch`, {});
    expect([none.status, none.body.error.code]).toEqual([409, 'no_feed_address']);
    expect(await count('jobs')).toBe(0);
  });

  it('is fetched by owners and admins only, and only in its own workspace', async () => {
    const id = await source();
    expect((await call('POST', `/sources/${id}/fetch`, {}, member)).status).toBe(403);
    expect((await b.owner.request('POST', `${base(b)}/sources/${id}/fetch`, {})).status).toBe(404);
    expect(await count('jobs')).toBe(0);
  });
});

describe('RSS ingestion, against the fake server', () => {
  it('stores link, date and excerpt as discovered signals of that workspace, and no author', async () => {
    const id = await source();
    await start();
    respond(item('n-1', 'Acme opens a plant', '<description>Short text.</description><author>Erika Beispiel</author>'), '<item><title>No link</title></item>');
    const job = await fetched(id);
    expect(job).toMatchObject({ status: 'succeeded', demo: false, result: { received: 2, recorded: 1, known: 0, skipped: 1, excluded: 0, total: 2 } });
    expect(requests).toEqual(['GET /feed.xml']);
    const [signal] = await signals();
    expect(signal).toMatchObject({ title: 'Acme opens a plant', url: 'http://news.example.test/n-1', excerpt: 'Short text.' });
    expect(JSON.stringify(signal)).not.toContain('Erika');
    expect(signal!.eventAt).not.toBeNull();
    expect(await signals(b)).toEqual([]);
    expect(await view(id)).toMatchObject({ lastRun: { status: 'succeeded' } });
  });

  it('types a fetched item by the wording rules, and says it was not stated', async () => {
    const id = await source();
    await start();
    respond(item('n-1', 'Synthetic GmbH news', '<description>We are hiring welders.</description>'));
    await fetched(id);
    const [stored] = (await call('GET', '/signals')).body.items;
    expect(stored).toMatchObject({ type: 'hiring', typeBasis: 'rule', aiClassification: 'skipped' });
  });

  it('records an item once when it arrives again, and applies the source exclusions', async () => {
    const id = await source();
    expect((await call('POST', `/sources/${id}/exclusions`, { field: 'keyword', value: 'vacuum' })).status).toBe(201);
    await start();
    respond(item('n-1', 'Acme opens a plant'), item('n-2', 'Vacuum cleaner sale'));
    expect((await fetched(id)).result).toMatchObject({ recorded: 1, excluded: 1 });
    expect((await fetched(id)).result).toMatchObject({ recorded: 0, known: 1, excluded: 1 });
    expect(await count('signals')).toBe(1);
    expect(await count('signal_sightings')).toBe(1);
  });

  it('does not store an item already past retention', async () => {
    const id = await source();
    await start();
    respond(`<item><title>Old</title><link>http://news.example.test/old</link><pubDate>${daysAgo(400).toUTCString()}</pubDate></item>`);
    expect((await fetched(id)).result).toMatchObject({ recorded: 0, skipped: 1 });
  });

  it.each([
    ['a DOCTYPE', { status: 200, type: 'application/rss+xml', body: '<!DOCTYPE rss><rss><channel/></rss>' }, 'invalid_xml'],
    ['a document that is not a feed', { status: 200, type: 'application/xml', body: '<a/>' }, 'invalid_response'],
    ['a web page', { status: 200, type: 'text/html', body: '<html/>' }, 'unsupported_content'],
    ['an error', { status: 500, type: 'text/xml', body: '' }, 'http_status'],
  ])('fails on %s and stores nothing', async (_, given, code) => {
    const id = await source();
    await start();
    answer = given;
    expect(await fetched(id)).toMatchObject({ status: 'failed', error: code });
    expect(await count('signals')).toBe(0);
  });

  it('respects robots.txt', async () => {
    const id = await source();
    await start();
    robots = 'User-agent: *\nDisallow: /';
    expect(await fetched(id)).toMatchObject({ status: 'failed', error: 'robots_disallowed' });
    expect(requests).toEqual([]);
  });

  it('stops at the daily limit, counted over both kinds of fetch', async () => {
    const id = await source();
    await admin(
      `INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, status, updated_at)
       SELECT gen_random_uuid(), $1, CASE WHEN n % 2 = 0 THEN 'ted.fetch' ELSE 'rss.fetch' END, 'seed-' || n, (SELECT user_id FROM memberships WHERE workspace_id = $1 AND role = 'owner'), 'succeeded', now() FROM generate_series(1, 100) n`,
      [a.workspaceId],
    );
    const response = await call('POST', `/sources/${id}/fetch`, {});
    expect([response.status, response.body.error.code]).toEqual([409, 'daily_limit_reached']);
  });
});

describe('an agent with an RSS source', () => {
  const agent = async (sourceId: string, more: Record<string, unknown> = {}) => {
    const icp = (await call('POST', '/icps', { name: 'ICP', criteria: { titles: [], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } })).body.id;
    const response = await call('POST', '/agents', { name: 'Synthetic agent', icpId: icp, sources: [{ sourceId }], ...more });
    expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
    return response.body.id as string;
  };
  const agentView = async (id: string) => (await call('GET', `/agents/${id}`)).body;

  it('runs it without a search query, by hand and when due', async () => {
    const id = await agent(await source(), { intervalHours: 1 });
    respond(item('n-1', 'Acme opens a plant'));
    await start();
    expect((await call('POST', `/agents/${id}/run`)).status).toBe(202);
    await until(() => agentView(id), (body) => body.runs[0]?.status === 'succeeded');
    await admin('UPDATE agents SET next_run_at = now()');
    const after = await until(() => agentView(id), (body) => body.runs.length === 2 && body.runs[0].status === 'succeeded');
    expect(after.runs[0]).toMatchObject({ trigger: 'schedule', fetches: [{ status: 'succeeded' }] });
    expect(requests).toHaveLength(2);
  });

  it('is not scheduled by a worker that may not fetch feeds', async () => {
    const id = await agent(await source(), { intervalHours: 1 });
    expect((await call('POST', `/agents/${id}/run`)).status).toBe(202);
    await start();
    await until(() => agentView(id), (body) => body.runs[0]?.status === 'succeeded');
    await worker!.queue.obliterate({ force: true });
    await worker!.close();
    await start(null);
    await admin('UPDATE agents SET next_run_at = now()');
    expect(await until(() => agentView(id), (body) => body.status === 'failed')).toMatchObject({ lastError: { code: 'no_fetchable_source' }, runs: [{ trigger: 'manual' }] });
    expect(requests).toHaveLength(1);
  });
});

describe('what the worker may write', () => {
  it('cannot attribute a sighting to a feed while only a TED fetch runs, or read signals with no fetch', async () => {
    const id = await source();
    respond(item('n-1', 'Acme opens a plant'));
    await start();
    await fetched(id);
    const [signal] = await admin<{ id: string }>('SELECT id FROM signals');
    await admin(
      `INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'ted.fetch', 'held', (SELECT user_id FROM memberships WHERE workspace_id = $1 AND role = 'owner'), 'running', now())`,
      [a.workspaceId],
    );
    const client = new pg.Client({ connectionString: urls.worker });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [a.workspaceId]);
      await expect(
        client.query(
          `INSERT INTO signal_sightings (id, workspace_id, signal_id, source_id, origin, url, retrieved_at) VALUES (gen_random_uuid(), $1, $2, $3, 'discovered', 'http://news.example.test/other', now())`,
          [a.workspaceId, signal!.id, id],
        ),
      ).rejects.toThrow(/row-level security/);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});
