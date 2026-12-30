import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

/** A fake TED: synthetic notices only; nothing here can reach the real one. */
const FAKE_URL = 'http://api.ted.example.test/v3/notices/search';
let server: Server;
let requests: { method: string; path: string; body: string }[] = [];
let answer: { status: number; headers: Record<string, string>; body: string };

const daysAgo = (days: number) => `${new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)}+01:00`;
const notice = (number: string, title: string, more: Record<string, unknown> = {}) => ({
  'publication-number': number,
  'notice-title': { eng: title },
  'publication-date': daysAgo(3),
  'buyer-country': ['DEU'],
  ...more,
});
const respond = (notices: unknown[], more: Record<string, unknown> = {}) => {
  answer = { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notices, totalNoticeCount: notices.length, timedOut: false, ...more }) };
};

let app: App;
let live: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

beforeAll(async () => {
  app = await startApp();
  live = await startApp(false, [], undefined, undefined, true);
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.url === '/robots.txt') return void response.writeHead(404).end();
      requests.push({ method: request.method!, path: request.url!, body });
      response.writeHead(answer.status, answer.headers).end(answer.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  await reset();
  requests = [];
  respond([]);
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
  url: FAKE_URL,
  resolve: async () => [{ address: '93.184.216.34', family: 4 }],
  dial: () => ({ address: '127.0.0.1', port: (server.address() as AddressInfo).port }),
});
const start = async (ted: ReturnType<typeof fake> | null = fake()) => {
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `ted-${process.pid}-${Date.now()}`, pollMs: 50, ted: ted ?? undefined });
};

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
async function source(kind = 'ted', tenant = a, name = 'TED') {
  const response = await tenant.owner.request('POST', `${base(tenant)}/sources`, { name, kind });
  expect(response.status).toBe(201);
  const id = response.body.id as string;
  if (kind === 'ted') await enable(id, tenant);
  return id;
}
/** A synthetic review: SF-15 lets nothing be fetched from a source without one. */
async function enable(id: string, tenant = a) {
  const at = `${base(tenant)}/sources/${id}`;
  const review = await tenant.owner.request('PUT', `${at}/review`, { reviewedOn: daysAgo(1).slice(0, 10), termsUrl: 'https://terms.example.test/ted' });
  expect(review.status).toBe(200);
  expect((await tenant.owner.request('PATCH', at, { enabled: true })).status).toBe(200);
}
async function finished(jobId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { body } = await call('GET', `/jobs/${jobId}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('job did not finish');
}
async function fetched(sourceId: string, query = 'synthetic query') {
  const response = await call('POST', `/sources/${sourceId}/fetch`, { query });
  expect([response.status, response.body.error?.message]).toEqual([202, undefined]);
  return finished(response.body.id);
}
const signals = async () => (await call('GET', '/signals?limit=100')).body.items as Array<{ id: string; title: string } & Record<string, unknown>>;
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);

describe('TED while live use is disabled', () => {
  it('refuses a fetch request and queues nothing', async () => {
    const sourceId = await source();
    const disabled = new (a.owner.constructor as new (url: string) => Client)(app.url);
    await disabled.signIn(a.email);
    const response = await disabled.request('POST', `${base()}/sources/${sourceId}/fetch`, { query: 'x' });
    expect([response.status, response.body.error.code]).toEqual([409, 'source_disabled']);
    expect(await count('jobs')).toBe(0);
  });

  it('makes the worker fail a queued fetch without a request', async () => {
    const sourceId = await source();
    await start(null);
    const job = await fetched(sourceId);
    expect([job.status, job.error]).toEqual(['failed', 'source_disabled']);
    expect(requests).toEqual([]);
    expect(await count('signals')).toBe(0);
  });
});

/** No worker is started here: with the setting on, a worker without the fake server would call the real TED. */
describe('TED with the server setting on', () => {
  let on: App;
  beforeAll(async () => {
    on = await startApp(false, [], undefined, undefined, false, undefined, false, undefined, true);
  });
  afterAll(async () => {
    await on.close();
  });
  const signedIn = async (email: string) => {
    const client = new (a.owner.constructor as new (url: string) => Client)(on.url);
    await client.signIn(email);
    return client;
  };

  it('still needs a recorded review, an enabled source and an owner or admin', async () => {
    const created = await a.owner.request('POST', `${base()}/sources`, { name: 'TED unreviewed', kind: 'ted' });
    const id = created.body.id as string;
    const owner = await signedIn(a.email);
    const ask = (client: Client) => client.request('POST', `${base()}/sources/${id}/fetch`, { query: 'x' });
    const reason = async () => (await owner.request('GET', `${base()}/sources/${id}`)).body.blockedReason;

    expect(await reason()).toBe('terms_review_missing');
    expect((await ask(owner)).body.error.code).toBe('source_not_enabled');
    await enable(id);
    expect(await reason()).toBe(null);
    expect((await ask(await signedIn('m@example.test'))).status).toBe(403);
    expect(await count('jobs')).toBe(0);
    expect((await ask(owner)).status).toBe(202);
    // Never dispatched.
    await admin('DELETE FROM job_outbox');
  });

  it('does not switch RSS on', async () => {
    const id = await source('rss', a, 'Feed');
    const owner = await signedIn(a.email);
    const response = await owner.request('POST', `${base()}/sources/${id}/fetch`, {});
    expect([response.status, response.body.error.code]).toEqual([409, 'source_disabled']);
  });
});

describe('TED ingestion, against the fake server', () => {
  it('posts the query for the four mapped fields and stores what comes back', async () => {
    const sourceId = await source();
    await start();
    respond([notice('900001-2026', 'Office furniture', { 'description-proc': { eng: 'Ask Erika Beispiel' }, 'winner-name': { eng: ['Max Beispiel'] } })], { totalNoticeCount: 250 });
    const job = await fetched(sourceId, 'synthetic query');
    expect(job).toMatchObject({ status: 'succeeded', demo: false, result: { received: 1, recorded: 1, known: 0, skipped: 0, total: 250, timedOut: false } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', path: '/v3/notices/search' });
    expect(JSON.parse(requests[0]!.body)).toEqual({
      query: 'synthetic query',
      fields: ['publication-number', 'notice-title', 'publication-date', 'buyer-country'],
      page: 1,
      limit: 100,
    });
    expect(await signals()).toEqual([
      expect.objectContaining({
        type: 'public_tender', title: 'Office furniture', url: 'https://ted.europa.eu/en/notice/900001-2026/html', excerpt: null,
        country: 'DE', countrySource: 'stated', language: 'en', languageSource: 'stated', firstOrigin: 'discovered', state: 'new',
        sources: [expect.objectContaining({ sourceId, sourceName: 'TED', origin: 'discovered' })],
      }),
    ]);
    const stored = await admin("SELECT to_jsonb(s)::text AS row FROM signals s UNION ALL SELECT to_jsonb(g)::text FROM signal_sightings g UNION ALL SELECT to_jsonb(j)::text FROM jobs j");
    expect(JSON.stringify(stored)).not.toContain('Beispiel');
  });

  it('records nothing twice and applies the duplicate rules across sources', async () => {
    const sourceId = await source();
    const manual = await source('manual', a, 'By hand');
    await call('POST', '/signals', { sourceId: manual, title: 'Road works', url: 'https://ted.europa.eu/en/notice/900002-2026/html' });
    await start();
    respond([notice('900001-2026', 'Office furniture'), notice('900002-2026', 'Road works'), notice('900003-2026', 'Office furniture'), notice('900001-2026', 'Office furniture')]);
    expect((await fetched(sourceId)).result).toMatchObject({ received: 4, recorded: 2, known: 2 });
    expect((await fetched(sourceId)).result).toMatchObject({ recorded: 0, known: 4 });
    expect(await count('signals')).toBe(3);
    expect(await count('signal_sightings')).toBe(4);
  });

  it('stores a full page', async () => {
    const sourceId = await source();
    await start();
    respond(Array.from({ length: 100 }, (_, index) => notice(`${910000 + index}-2026`, `Tender ${index}`)));
    expect((await fetched(sourceId)).result).toMatchObject({ received: 100, recorded: 100 });
    expect(await count('signals')).toBe(100);
  });

  it('skips unusable notices and ones older than the retention period', async () => {
    const sourceId = await source();
    await start();
    respond([notice('bad', 'No number'), notice('900001-2026', 'Old', { 'publication-date': daysAgo(200) }), notice('900002-2026', 'New')]);
    expect((await fetched(sourceId)).result).toMatchObject({ received: 3, recorded: 1, skipped: 2 });
    expect((await signals()).map((item) => item.title)).toEqual(['New']);
  });

  it.each([
    ['an error status', { status: 500, headers: {}, body: '' }, 'http_status'],
    ['a redirect', { status: 302, headers: { location: 'http://elsewhere.test/' }, body: '' }, 'http_status'],
    ['a page instead of JSON', { status: 200, headers: { 'content-type': 'text/html' }, body: '<p>' }, 'unsupported_content'],
    ['another shape', { status: 200, headers: { 'content-type': 'application/json' }, body: '{"error":"no"}' }, 'invalid_response'],
  ])('fails on %s and stores nothing', async (_name, given, error) => {
    const sourceId = await source();
    await start();
    answer = given;
    const job = await fetched(sourceId);
    expect([job.status, job.error]).toEqual(['failed', error]);
    expect(await count('signals')).toBe(0);
    // No silent retry against the source.
    await new Promise((done) => setTimeout(done, 1200));
    expect(requests).toHaveLength(1);
  });

  it('is started by managers, for a TED source of their own workspace, one at a time', async () => {
    const sourceId = await source();
    const manual = await source('manual', a, 'By hand');
    const other = await source('ted', b);
    expect((await call('POST', `/sources/${sourceId}/fetch`, { query: 'x' }, member)).status).toBe(403);
    expect((await call('POST', `/sources/${manual}/fetch`, { query: 'x' })).body.error.code).toBe('not_a_ted_source');
    expect((await call('POST', `/sources/${other}/fetch`, { query: 'x' })).status).toBe(404);
    for (const body of [{}, { query: '' }, { query: 'x', page: 0 }, { query: 'x', page: 151 }, { query: 'x', limit: 250 }]) {
      expect((await call('POST', `/sources/${sourceId}/fetch`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect((await call('POST', `/sources/${sourceId}/fetch`, { query: 'x' })).status).toBe(202);
    const second = await call('POST', `/sources/${sourceId}/fetch`, { query: 'x' });
    expect([second.status, second.body.error.code]).toEqual([409, 'fetch_in_progress']);
  });

  it('gives the worker the signal tables only while a fetch is running in that workspace', async () => {
    await source();
    const asWorker = async (sql: string) => {
      const client = new pg.Client({ connectionString: urls.worker });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.workspace_id', $1, true)", [a.workspaceId]);
        return (await client.query(sql)).rowCount;
      } finally {
        await client.end();
      }
    };
    const insert = `INSERT INTO signals (id, workspace_id, first_origin, title, url, retrieved_at, dated_at, content_hash) VALUES (gen_random_uuid(), '${a.workspaceId}', 'discovered', 't', 'https://x.test', now(), now(), 'h')`;
    expect(await asWorker('SELECT id FROM signal_sources')).toBe(0);
    await expect(asWorker(insert)).rejects.toThrow(/row-level security/);
    await expect(asWorker('SELECT excerpt FROM signals')).rejects.toThrow(/permission denied/);
    await expect(asWorker('DELETE FROM signals')).rejects.toThrow(/permission denied/);
    await expect(asWorker('UPDATE signals SET title = title')).rejects.toThrow(/permission denied/);
    await admin(
      `INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, created_by_id, updated_at) VALUES (gen_random_uuid(), $1, 'ted.fetch', 'running', 'k', $2, now())`,
      [a.workspaceId, a.userId],
    );
    expect(await asWorker('SELECT id FROM signal_sources')).toBe(1);
  });
});

describe('the database bounds what the runtime roles can do', () => {
  async function as(url: string, userId: string, sql: string) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [a.workspaceId, userId]);
      return (await client.query(sql)).rowCount;
    } finally {
      await client.end();
    }
  }
  const job = (type: string) =>
    admin(`INSERT INTO jobs (id, workspace_id, type, status, idempotency_key, created_by_id, updated_at) VALUES (gen_random_uuid(), $1, $2, 'running', gen_random_uuid(), $3, now())`, [
      a.workspaceId,
      type,
      a.userId,
    ]);

  it('lets the worker record a job outcome, not change what a job is', async () => {
    await job('demo');
    for (const column of ["type = 'ted.fetch'", "input = '{}'", 'created_by_id = id::text', 'workspace_id = workspace_id', 'idempotency_key = id::text']) {
      await expect(as(urls.worker, '', `UPDATE jobs SET ${column}`), column).rejects.toThrow(/permission denied/);
    }
    expect(await as(urls.worker, '', "UPDATE jobs SET status = 'succeeded', attempts = 1, result = '{}', error = NULL, updated_at = now()")).toBe(1);
  });

  it('lets the worker add only discovered records, from a TED source', async () => {
    const ted = await source();
    const manual = await source('manual', a, 'By hand');
    await job('ted.fetch');
    const signal = (origin: string) =>
      `INSERT INTO signals (id, workspace_id, first_origin, title, url, retrieved_at, dated_at, content_hash) VALUES (gen_random_uuid(), '${a.workspaceId}', '${origin}', 't', 'https://x.test', now(), now(), 'h')`;
    await expect(as(urls.worker, '', signal('manual'))).rejects.toThrow(/row-level security/);
    expect(await as(urls.worker, '', signal('discovered'))).toBe(1);
    const kept = signal('discovered').replace('content_hash)', 'content_hash, kept_at)').replace("'h')", "'h', now())");
    await expect(as(urls.worker, '', kept)).rejects.toThrow(/row-level security/);
    const future = signal('discovered').replace('now(), now()', "now() + interval '1 year', now() + interval '1 year'");
    await expect(as(urls.worker, '', future)).rejects.toThrow(/row-level security/);
    await admin(signal('discovered'));
    const sighting = (sourceId: string, origin: string) =>
      `INSERT INTO signal_sightings (id, workspace_id, signal_id, source_id, origin, url, retrieved_at) SELECT gen_random_uuid(), workspace_id, id, '${sourceId}', '${origin}', url, now() FROM signals`;
    await expect(as(urls.worker, '', sighting(manual, 'discovered'))).rejects.toThrow(/row-level security/);
    await expect(as(urls.worker, '', sighting(ted, 'manual'))).rejects.toThrow(/row-level security/);
    expect(await as(urls.worker, '', sighting(ted, 'discovered'))).toBe(1);
  });

  it('keeps a signal’s content changeable by managers only', async () => {
    const manual = await source('manual', a, 'By hand');
    await call('POST', '/signals', { sourceId: manual, title: 'T', url: 'https://news.example.test/t', excerpt: 'x' });
    const memberId = (await admin<{ user_id: string }>("SELECT user_id FROM memberships WHERE role = 'member'"))[0]!.user_id;
    for (const column of ["url = 'https://elsewhere.test/'", 'excerpt = NULL', "type = 'hiring'", "content_hash = 'h'", 'event_at = now()', "country = 'DE', country_source = 'stated'"]) {
      await expect(as(urls.app, memberId, `UPDATE signals SET ${column}`), column).rejects.toThrow(/Owners and Admins/);
    }
    // Triage stays open to members.
    expect(await as(urls.app, memberId, "UPDATE signals SET state = 'saved', kept_at = now()")).toBe(1);
  });
});

describe('deleting everything from one source', () => {
  const remove = (sourceId: string, query = '?confirmation=delete', client: Client = a.owner) => call('DELETE', `/sources/${sourceId}${query}`, undefined, client);
  async function record(sourceId: string, number: number, more: Record<string, unknown> = {}) {
    const response = await call('POST', '/signals', { sourceId, title: `Event ${number}`, url: `https://news.example.test/${number}`, excerpt: `Text ${number}`, ...more });
    return response.body.id as string;
  }

  it('needs a manager, the typed confirmation and a source of their own workspace', async () => {
    const sourceId = await source('manual', a, 'One');
    await record(sourceId, 1);
    const other = await source('manual', b, 'Theirs');
    expect((await remove(sourceId, '?confirmation=delete', member)).status).toBe(403);
    expect((await remove(sourceId, '')).body.error.code).toBe('confirmation_required');
    expect((await remove(sourceId, '?confirmation=yes')).status).toBe(422);
    expect((await remove(other)).status).toBe(404);
    expect([await count('signal_sources'), await count('signals')]).toEqual([2, 1]);
  });

  it('keeps what another source supports, and companies and other data', async () => {
    const one = await source('manual', a, 'One');
    const two = await source('manual', a, 'Two');
    const only = await record(one, 1, { externalId: 'x1' });
    const firstHere = await record(one, 2);
    await record(two, 2, { url: 'https://mirror.example.test/2' });
    const firstThere = await record(two, 3);
    await record(one, 3, { url: 'https://mirror.example.test/3' });
    const untouched = await record(two, 4);
    const company = (await call('POST', `/signals/${only}/convert`, { name: 'Exemple' })).body.id;
    const theirs = await source('manual', b, 'Theirs');
    await b.owner.request('POST', `${base(b)}/signals`, { sourceId: theirs, title: 'Event 1', url: 'https://news.example.test/1' });

    const response = await remove(one);
    expect([response.status, response.body]).toEqual([200, { deletedSignals: 1, keptSignals: 2 }]);
    const left = Object.fromEntries((await signals()).map((item) => [item.id, item]));
    expect(Object.keys(left).sort()).toEqual([firstHere, firstThere, untouched].sort());
    // What the withdrawn source wrote goes with it; the other source's address and attribution remain.
    expect(left[firstHere]).toMatchObject({ url: 'https://mirror.example.test/2', excerpt: null, sources: [expect.objectContaining({ sourceId: two })] });
    expect(left[firstThere]).toMatchObject({ url: 'https://news.example.test/3', excerpt: 'Text 3', sources: [expect.objectContaining({ sourceId: two })] });
    expect((await call('GET', `/companies/${company}`)).status).toBe(200);
    expect((await call('GET', '/sources')).body.items.map((item: { id: string }) => item.id)).toEqual([two]);
    expect((await b.owner.request('GET', `${base(b)}/signals`)).body.items).toHaveLength(1);
    expect(await admin("SELECT 1 FROM audit_logs WHERE action = 'source.deleted' AND target_id = $1", [one])).toHaveLength(1);
  });

  it('leaves on a shared record only what a remaining source supports', async () => {
    const [one, two, three] = [await source('manual', a, 'One'), await source('manual', a, 'Two'), await source('manual', a, 'Three')];
    const id = await record(one, 7, { type: 'hiring', eventDate: new Date(Date.now() - 86_400_000).toISOString(), country: 'DE', language: 'de' });
    await record(two, 7, { url: 'https://two.example.test/7' });
    await record(three, 7, { url: 'https://three.example.test/7' });
    const stored = async () => (await admin<Record<string, unknown>>('SELECT * FROM signals WHERE id = $1', [id]))[0]!;
    const before = await stored();

    expect((await remove(one)).status).toBe(200);
    const after = await stored();
    // Nothing the other reports are known to have said survives but the title they matched on.
    expect(after).toMatchObject({ url: 'https://two.example.test/7', excerpt: null, type: null, event_at: null, country: null, country_source: null, language: null, language_source: null });
    expect(after.content_hash).not.toBe(before.content_hash);
    expect(after).toMatchObject({ first_origin: before.first_origin, retrieved_at: before.retrieved_at, dated_at: before.dated_at, title: before.title });

    expect((await remove(two)).status).toBe(200);
    expect(await stored()).toMatchObject({ url: 'https://three.example.test/7', first_origin: before.first_origin });
    expect(JSON.stringify(await admin('SELECT url FROM signals UNION ALL SELECT url FROM signal_sightings'))).not.toContain('two.example');
  });

  it('keeps the values of a record whose first report remains', async () => {
    const [one, two] = [await source('manual', a, 'One'), await source('manual', a, 'Two')];
    const id = await record(one, 8, { type: 'hiring', country: 'DE' });
    await record(two, 8);
    await remove(two);
    expect((await call('GET', `/signals/${id}`)).body).toMatchObject({ type: 'hiring', country: 'DE', excerpt: 'Text 8', url: 'https://news.example.test/8' });
  });

  it('keeps a TED record’s discovered origin after TED is withdrawn', async () => {
    const ted = await source();
    const manual = await source('manual', a, 'By hand');
    await start();
    respond([notice('900009-2026', 'Road works')]);
    await fetched(ted);
    await call('POST', '/signals', { sourceId: manual, title: 'Road works', url: 'https://ted.europa.eu/en/notice/900009-2026/html' });
    expect((await remove(ted)).body).toEqual({ deletedSignals: 0, keptSignals: 1 });
    expect(await signals()).toEqual([expect.objectContaining({ firstOrigin: 'discovered', type: null, country: null, language: null, eventDate: null })]);
  });

  it('is not open to a member at the database', async () => {
    await source('manual', a, 'One');
    const memberId = (await admin<{ user_id: string }>("SELECT user_id FROM memberships WHERE role = 'member'"))[0]!.user_id;
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [a.workspaceId, memberId]);
      expect((await client.query('DELETE FROM signal_sources')).rowCount).toBe(0);
    } finally {
      await client.end();
    }
  });
});
