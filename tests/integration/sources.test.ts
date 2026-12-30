/** SF-15: terms review, exclusion rules, state and coverage of sources. Synthetic records and a fake TED only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let server: Server;
let requests = 0;
let status = 200;
let notices: unknown[] = [];
let app: App;
let live: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const notice = (number: string, title: string, country = 'DEU') => ({ 'publication-number': number, 'notice-title': { eng: title }, 'publication-date': `${day(3)}+01:00`, 'buyer-country': [country] });

beforeAll(async () => {
  app = await startApp();
  live = await startApp(false, [], undefined, undefined, true);
  server = createServer((request, response) => {
    request.resume().on('end', () => {
      if (request.url === '/robots.txt') return void response.writeHead(404).end();
      requests++;
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ notices, totalNoticeCount: notices.length, timedOut: false }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  await reset();
  [requests, status, notices] = [0, 200, []];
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

const start = async () => {
  const ted = {
    url: 'http://api.ted.example.test/v3/notices/search',
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    dial: () => ({ address: '127.0.0.1', port: (server.address() as AddressInfo).port }),
  };
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `sources-${process.pid}-${Date.now()}`, pollMs: 50, ted });
};

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
async function source(kind = 'ted', name = 'Synthetic source') {
  const response = await call('POST', '/sources', { name, kind });
  expect(response.status).toBe(201);
  return response.body.id as string;
}
const review = { reviewedOn: day(1), termsUrl: 'https://terms.example.test/reuse', notes: 'Synthetic review.' };
async function enabled() {
  const id = await source();
  expect((await call('PUT', `/sources/${id}/review`, review)).status).toBe(200);
  expect((await call('PATCH', `/sources/${id}`, { enabled: true })).status).toBe(200);
  return id;
}
const view = async (id: string) => (await call('GET', `/sources/${id}`)).body;
async function fetched(sourceId: string) {
  const response = await call('POST', `/sources/${sourceId}/fetch`, { query: 'synthetic' });
  expect([response.status, response.body.error?.message]).toEqual([202, undefined]);
  for (let attempt = 0; attempt < 100; attempt++) {
    const { body } = await call('GET', `/jobs/${response.body.id}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('job did not finish');
}
const report = (sourceId: string, title: string, more: Record<string, unknown> = {}) =>
  call('POST', '/signals', { sourceId, title, url: `https://news.example.test/${encodeURIComponent(title)}`, ...more }, member);
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);

describe('the terms review', () => {
  it('is needed to enable a source and to fetch from it', async () => {
    const id = await source();
    expect(await view(id)).toMatchObject({ enabled: false, review: null, blockedReason: 'terms_review_missing' });
    expect((await call('PATCH', `/sources/${id}`, { enabled: true })).body.error.code).toBe('review_required');
    expect((await call('POST', `/sources/${id}/fetch`, { query: 'x' })).body.error.code).toBe('source_not_enabled');
    const reviewed = await call('PUT', `/sources/${id}/review`, review);
    expect(reviewed.body).toMatchObject({ enabled: false, blockedReason: 'not_enabled', review: { ...review, reviewedById: expect.any(String) } });
    expect((await call('PATCH', `/sources/${id}`, { enabled: true })).body).toMatchObject({ enabled: true, blockedReason: null, nextRun: 'manual only', lastRun: null });
    expect((await call('PATCH', `/sources/${id}`, { enabled: false })).body).toMatchObject({ enabled: false, blockedReason: 'not_enabled' });
    const actions = await admin<{ action: string }>("SELECT action FROM audit_logs WHERE target_type = 'signal_source' ORDER BY created_at");
    expect(actions.map((row) => row.action)).toEqual(['source.created', 'source.reviewed', 'source.enabled', 'source.disabled']);
  });

  it('does not make live TED use possible', async () => {
    const id = await enabled();
    const owner = new (a.owner.constructor as new (url: string) => Client)(app.url);
    await owner.signIn(a.email);
    expect((await owner.request('GET', `${base()}/sources/${id}`)).body.blockedReason).toBe('live_use_disabled');
    const refused = await owner.request('POST', `${base()}/sources/${id}/fetch`, { query: 'x' });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'source_disabled']);
    expect(await count('jobs')).toBe(0);
  });

  it('refuses an undated, future or unaddressed review, members and other workspaces', async () => {
    const id = await source();
    for (const body of [{ termsUrl: review.termsUrl }, { ...review, reviewedOn: day(-2) }, { reviewedOn: review.reviewedOn }, { ...review, termsUrl: 'file:///etc/passwd' }]) {
      expect((await call('PUT', `/sources/${id}/review`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect((await call('PUT', `/sources/${id}/review`, review, member)).status).toBe(403);
    expect((await call('PATCH', `/sources/${id}`, { enabled: true }, member)).status).toBe(403);
    expect((await b.owner.request('PUT', `${base(b)}/sources/${id}/review`, review)).status).toBe(404);
    expect((await b.owner.request('GET', `${base(b)}/sources/${id}`)).status).toBe(404);
    expect((await call('GET', `/sources/${id}`, undefined, member)).status).toBe(200);
  });

  it('is held by the database, and manual entry needs none', async () => {
    const id = await source();
    await expect(admin(`UPDATE signal_sources SET enabled = true WHERE id = '${id}'`)).rejects.toThrow('signal_sources_enabled');
    const manual = await source('manual', 'By hand');
    expect(await view(manual)).toMatchObject({ enabled: null, blockedReason: null, nextRun: null });
    expect((await call('PATCH', `/sources/${manual}`, { enabled: true })).body.error.code).toBe('not_applicable');
    expect((await report(manual, 'Recorded by hand')).status).toBe(201);
  });

  it('is checked again by the worker', async () => {
    const id = await enabled();
    const queued = await call('POST', `/sources/${id}/fetch`, { query: 'x' });
    await call('PATCH', `/sources/${id}`, { enabled: false });
    await start();
    for (let attempt = 0; attempt < 100 && (await view(id)).lastRun.status !== 'failed'; attempt++) await new Promise((done) => setTimeout(done, 100));
    expect((await call('GET', `/jobs/${queued.body.id}`)).body).toMatchObject({ status: 'failed', error: 'source_not_enabled' });
    expect(requests).toBe(0);
  });
});

describe('exclusion rules', () => {
  const add = (id: string, field: string, value: string, client?: Client) => call('POST', `/sources/${id}/exclusions`, { field, value }, client);

  it('keep a report out, count it and name the rule', async () => {
    const id = await source('manual');
    const rule = (await add(id, 'keyword', 'furniture')).body;
    const refused = await report(id, 'Office furniture');
    expect([refused.status, refused.body.error.code, refused.body.error.message]).toEqual([409, 'excluded_by_source', 'Excluded by this source\'s rule: keyword "furniture"']);
    expect(await count('signals')).toBe(0);
    expect((await view(id)).exclusions).toEqual([expect.objectContaining({ id: rule.id, excludedCount: 1, lastExcludedAt: expect.any(String) })]);
    // Another source's report of it is its own.
    expect((await report(await source('manual', 'Other'), 'Office furniture')).status).toBe(201);
  });

  it('apply to fetched notices', async () => {
    const id = await enabled();
    await add(id, 'keyword', 'furniture');
    await add(id, 'country', 'AT');
    notices = [notice('900001-2026', 'Office furniture'), notice('900002-2026', 'Road works', 'AUT'), notice('900003-2026', 'School furniture'), notice('900004-2026', 'Pumps')];
    await start();
    expect((await fetched(id)).result).toMatchObject({
      received: 4, recorded: 1, excluded: 3,
      exclusions: [{ field: 'keyword', value: 'furniture', items: 2 }, { field: 'country', value: 'AT', items: 1 }],
    });
    expect((await view(id)).exclusions.map((entry: { excludedCount: number }) => entry.excludedCount)).toEqual([2, 1]);
    expect((await call('GET', '/signals')).body.items.map((item: { title: string }) => item.title)).toEqual(['Pumps']);
  });

  it('are changed by managers only, take valid values once, and go when removed', async () => {
    const id = await source('manual');
    for (const [field, value] of [['country', 'de'], ['type', 'rumour'], ['domain', 'https://x.test/a'], ['keyword', ' '], ['name', 'x']] as const) {
      expect((await add(id, field, value)).status, `${field} ${value}`).toBe(422);
    }
    expect((await add(id, 'keyword', 'furniture', member)).status).toBe(403);
    const first = await add(id, 'domain', 'Example.TEST');
    expect((await add(id, 'domain', 'example.test')).body.id).toBe(first.body.id);
    expect((await call('DELETE', `/sources/${id}/exclusions/${first.body.id}`, undefined, member)).status).toBe(403);
    expect((await b.owner.request('DELETE', `${base(b)}/sources/${id}/exclusions/${first.body.id}`)).status).toBe(404);
    expect((await call('DELETE', `/sources/${id}/exclusions/${first.body.id}`)).status).toBe(204);
    expect((await report(id, 'Office furniture')).status).toBe(201);
  });

  it('let the database keep members from the rules', async () => {
    const id = await source('manual');
    await add(id, 'keyword', 'furniture');
    const user = (await admin<{ id: string }>("SELECT id FROM users WHERE email = 'm@example.test'"))[0]!.id;
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [user, a.workspaceId]);
      expect((await client.query('DELETE FROM source_exclusions')).rowCount).toBe(0);
      await expect(client.query("UPDATE source_exclusions SET value = 'x'")).rejects.toThrow('permission denied');
    } finally {
      await client.end();
    }
    expect(await count('source_exclusions')).toBe(1);
  });
});

describe('source state and coverage', () => {
  it('shows a failing source its error, and keeps the last success', async () => {
    const id = await enabled();
    await start();
    await fetched(id);
    const good = await view(id);
    expect(good).toMatchObject({ lastRun: { status: 'succeeded', error: null }, lastSuccessAt: expect.any(String) });
    status = 500;
    await fetched(id);
    expect(await view(id)).toMatchObject({ lastRun: { status: 'failed', error: 'http_status' }, lastSuccessAt: good.lastSuccessAt });
    expect((await call('GET', '/sources')).body.items[0].lastRun).toMatchObject({ status: 'failed', error: 'http_status' });
  });

  it('shows a run that never finished as stalled', async () => {
    const id = await enabled();
    await call('POST', `/sources/${id}/fetch`, { query: 'x' });
    await admin("UPDATE jobs SET status = 'running', updated_at = now() - interval '11 minutes'");
    expect((await view(id)).lastRun).toMatchObject({ status: 'failed', error: 'stalled' });
  });

  it('counts records and unknown values per country as stored', async () => {
    const id = await source('manual');
    await report(id, 'One', { country: 'DE', type: 'hiring', language: 'de', eventDate: day(2) });
    await report(id, 'Two', { country: 'DE' });
    await report(id, 'Three', { type: 'funding' });
    await report(await source('manual', 'Other'), 'Four', { country: 'DE' });
    expect((await view(id)).coverage).toEqual([
      { country: 'DE', records: 2, unknown: { type: 1, eventDate: 1, language: 1 } },
      { country: null, records: 1, unknown: { type: 0, eventDate: 1, language: 1 } },
    ]);
  });
});
