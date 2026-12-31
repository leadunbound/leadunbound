/** P04: company facts a person records, the on-demand website fetch, and the score they feed. Synthetic only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

const PAGE = '<html><body><h1>Acme</h1><p>We are a pump manufacturer with 120 employees.</p></body></html>';
let site: Server;
let requested: string[];
let redirect: string | null;
let app: App;
let live: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let company: string;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

beforeAll(async () => {
  site = createServer((request, response) => {
    requested.push(`${request.headers.host}${request.url}`);
    if (request.url === '/robots.txt') return void response.writeHead(404).end();
    if (redirect && !request.headers.host!.startsWith('elsewhere')) return void response.writeHead(302, { location: redirect }).end();
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  app = await startApp();
  live = await startApp(false, [], undefined, undefined, false, undefined, false, undefined, false, { dailyLimit: 2 });
});
beforeEach(async () => {
  await reset();
  requested = [];
  redirect = null;
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  company = (await admin<{ id: string }>("INSERT INTO companies (id, workspace_id, first_origin, name, name_key, domain) VALUES (gen_random_uuid(), $1, 'manual', 'Acme', 'acme', 'acme.example.test') RETURNING id", [a.workspaceId]))[0]!.id;
});
afterEach(async () => {
  await worker?.queue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  await app.close();
  await live.close();
  site.closeAllConnections();
  site.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
/** The same session against the installation where live fetching is on. */
const liveCall = async (method: string, path: string, body?: unknown) => {
  const client = new (a.owner.constructor as typeof import('./helpers.js').Client)(live.url);
  client.cookie = a.owner.cookie;
  return client.request(method, `${base()}${path}`, body);
};
const start = (access: { web?: null } = {}) =>
  startWorker({
    databaseUrl: urls.worker,
    valkeyUrl,
    queueName: `jobs-${crypto.randomUUID()}`,
    aiQueueName: `ai-${crypto.randomUUID()}`,
    pollMs: 30,
    purgeMs: 3_600_000,
    web: access.web === null ? undefined : { resolve: async () => [{ address: '93.184.215.14', family: 4 }], dial: () => ({ address: '127.0.0.1', port: (site.address() as AddressInfo).port }) },
  });
const settled = async () => {
  for (let i = 0; i < 100; i++) {
    const { fetch } = (await call('GET', `/companies/${company}/enrichment`)).body;
    if (fetch && !['queued', 'running'].includes(fetch.status)) return (await call('GET', `/companies/${company}/enrichment`)).body;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the fetch did not finish');
};
const fact = (field: string, body: unknown, client?: Client) => call('PUT', `/companies/${company}/facts/${field}`, body, client);

describe('company facts', () => {
  it('records industry, type and size with their source and date, for Owners and Admins', async () => {
    const source = 'https://acme.example.test/about';
    expect((await fact('industry', { value: 'Pumps', sourceUrl: source })).status).toBe(200);
    await fact('company_size', { value: '120', sourceUrl: source });
    expect((await fact('company_size', { value: '130', sourceUrl: source })).status).toBe(200);
    const { facts } = (await call('GET', `/companies/${company}/enrichment`, undefined, member)).body;
    expect(facts).toEqual([
      expect.objectContaining({ field: 'company_size', value: '130', sourceUrl: source, recordedBy: a.userId }),
      expect.objectContaining({ field: 'industry', value: 'Pumps' }),
    ]);
    expect(Date.parse(facts[0].recordedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await call('DELETE', `/companies/${company}/facts/industry`)).status).toBe(204);
    expect((await fact('revenue', { value: '1', sourceUrl: source })).status).toBe(422);
    expect((await fact('industry', { value: 'Pumps', sourceUrl: 'javascript:alert(1)' })).status).toBe(422);
    expect((await fact('industry', { value: 'Pumps', sourceUrl: source }, member)).status).toBe(403);
    expect((await b.owner.request('PUT', `${base(b)}/companies/${company}/facts/industry`, { value: 'x', sourceUrl: source })).status).toBe(404);
  });
});

describe('website enrichment', () => {
  const request = () => liveCall('POST', `/companies/${company}/enrichment`);

  it('is off unless the server turns it on', async () => {
    expect((await call('POST', `/companies/${company}/enrichment`)).body.error.code).toBe('enrichment_disabled');
    expect(await admin("SELECT id FROM jobs WHERE type = 'company.fetch'")).toEqual([]);
  });

  it('is not read by a worker that has website reading off, even when already queued', async () => {
    worker = await start({ web: null });
    expect((await request()).status).toBe(202);
    expect((await settled()).fetch).toMatchObject({ status: 'failed', error: 'fetching_off' });
    expect(requested).toEqual([]);
  });

  it("reads only the company's own domain, on request, and keeps the text with its address", async () => {
    worker = await start();
    expect((await request()).status).toBe(202);
    const held = await settled();
    expect(held.fetch).toMatchObject({ status: 'succeeded', url: 'http://acme.example.test/' });
    expect(held.fetch.pages[0].text).toContain('pump manufacturer');
    expect(held.facts).toEqual([]);
    expect(requested.every((one) => one.startsWith('acme.example.test'))).toBe(true);
    expect((await call('GET', `/companies/${company}/enrichment`, undefined, member)).body.fetch).toBeNull();
  });

  it('refuses a redirect to another site', async () => {
    worker = await start();
    redirect = 'http://elsewhere.example.test/';
    await request();
    expect((await settled()).fetch).toMatchObject({ status: 'failed', error: 'other_site' });
  });

  it('stops at the daily budget and shows what is used', async () => {
    await request();
    expect((await request()).body.error.code).toBe('fetch_in_progress');
    await admin("UPDATE jobs SET status = 'failed' WHERE type = 'company.fetch'");
    await request();
    await admin("UPDATE jobs SET status = 'failed' WHERE type = 'company.fetch'");
    expect((await request()).body.error.code).toBe('daily_limit_reached');
    expect((await liveCall('GET', `/companies/${company}/enrichment`)).body.budget).toEqual({ used: 2, limit: 2 });
    expect(await admin("SELECT id FROM jobs WHERE type = 'company.fetch'")).toHaveLength(2);
  });

  it('asks nothing for a company without a domain or on the blocklist', async () => {
    await call('POST', '/suppressions', { kind: 'domain', value: 'acme.example.test' });
    expect((await request()).body.error.code).toBe('blocked');
    await admin('UPDATE companies SET domain = NULL');
    expect((await request()).body.error.code).toBe('no_website');
  });
});

describe('score', () => {
  it('is shown in the review queue with its parts, and follows the recorded facts', async () => {
    const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
    await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email: 'p@example.test', jobTitle: 'Buyer', companyId: company });
    const lead = async () => (await call('GET', '/review')).body.items[0];
    expect((await lead()).score).toMatchObject({ total: 8, band: 'low', unknown: ['fit', 'intent', 'recency'] });
    await call('POST', '/icps', { name: 'Pumps', criteria: { titles: ['Buyer'], countries: [], industries: ['Pumps'], companyTypes: [], companySizes: ['50-200'] } });
    expect((await lead()).icp.outcome).toBe('unknown');
    await fact('industry', { value: 'Pumps', sourceUrl: 'https://acme.example.test/' });
    await fact('company_size', { value: '120', sourceUrl: 'https://acme.example.test/' });
    expect((await lead()).icp.outcome).toBe('match');
    expect((await lead()).score).toMatchObject({ total: 53, unknown: ['intent', 'recency'] });
    const csv = await (await fetch(new URL(`${base()}/contacts/export`, app.url), { headers: { cookie: a.owner.cookie } })).text();
    expect(csv.split(/\r?\n/)[0]).toContain('"score","scoreBand","review"');
    expect(csv.split(/\r?\n/)[1]).toContain('"53","low","needs_review"');
  });
});
