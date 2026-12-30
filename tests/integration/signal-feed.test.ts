/** PG-09: priority order, ICP matching and matched criteria in the feed API. Synthetic records only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let sourceId: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  sourceId = (await call('POST', '/sources', { name: 'Entered by hand', kind: 'manual' })).body.id;
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

let sequence = 0;
async function signal(more: Record<string, unknown> = {}) {
  sequence++;
  const response = await call('POST', '/signals', { sourceId, title: `Event ${sequence}`, url: `https://news.example.test/${sequence}`, eventDate: daysAgo(1), ...more });
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body.id as string;
}
/** A signal about a company in that country: ICPs match the company's, never the event's. */
async function about(companyCountry: string, more: Record<string, unknown> = {}) {
  const id = await signal(more);
  expect((await call('POST', `/signals/${id}/convert`, { name: `Company ${sequence}`, country: companyCountry })).status).toBe(201);
  return id;
}
const icp = async (criteria: unknown, name = 'ICP', tenant = a) => (await tenant.owner.request('POST', `${base(tenant)}/icps`, { name, criteria })).body.id as string;
const feed = async (query = '', client: Client = a.owner) => (await call('GET', `/signals${query}`, undefined, client)).body;
const ids = async (query = '') => ((await feed(query)).items as Array<{ id: string }>).map((item) => item.id);

/** Four events: a match, two unknowns of different age and type, and a mismatch. */
async function four() {
  return {
    mismatch: await about('FR', { type: 'public_tender' }),
    old: await signal({ type: 'public_tender', eventDate: daysAgo(40) }),
    news: await signal({ type: 'product_announcement' }),
    match: await about('DE', { type: 'product_announcement', eventDate: daysAgo(20) }),
  };
}

describe('the feed with no ICP', () => {
  it('works, with every outcome unknown', async () => {
    await four();
    const { items } = await feed();
    expect(items).toHaveLength(4);
    for (const item of items) expect(item).toMatchObject({ icp: { outcome: 'unknown', results: [] }, priority: null });
    expect((await feed('?icpMatch=match')).items).toEqual([]);
  });
});

describe('priority order', () => {
  it('orders by match, age, type and date, and lists its reasons', async () => {
    await icp({ countries: ['DE'] });
    const made = await four();
    const { items } = await feed('?sort=priority', member);
    expect(items.map((item: { id: string }) => item.id)).toEqual([made.match, made.news, made.old, made.mismatch]);
    expect(items[0].priority.reasons).toEqual(['ICP: match', '8 to 30 days old (event date)', 'Type: product announcement']);
    expect(items[3].priority.reasons[0]).toBe('ICP: no match');
  });

  it('is the same across pages, also when an item leaves between them', async () => {
    await icp({ countries: ['DE'] });
    const made = await four();
    const whole = await ids('?sort=priority');
    const first = await feed('?sort=priority&limit=2');
    // Dismissing something already seen must not make the next page skip anything.
    await call('PUT', `/signals/${made.match}/state`, { state: 'dismissed', reason: 'other' });
    const second = await feed(`?sort=priority&limit=2&cursor=${first.nextCursor}`);
    expect([...first.items, ...second.items].map((item: { id: string }) => item.id)).toEqual(whole);
    expect(second.nextCursor).toBeNull();
    expect(await ids('?sort=priority')).not.toContain(made.match);
  });

  it('refuses a cursor of the other order', async () => {
    await four();
    const byDate = (await feed('?limit=1')).nextCursor;
    const byPriority = (await feed('?sort=priority&limit=1')).nextCursor;
    for (const query of [`?sort=priority&cursor=${byDate}`, `?cursor=${byPriority}`, '?sort=priority&cursor=x', '?sort=score']) {
      expect((await call('GET', `/signals${query}`)).status, query).toBe(422);
    }
  });
});

describe('ICP matching in the feed', () => {
  it('matches the selected ICP, or all of them, and returns the criteria', async () => {
    const germany = await icp({ countries: ['DE'], industries: [] }, 'Germany');
    const france = await icp({ countries: ['FR'], exclusions: { industries: ['Resellers'] } }, 'France');
    const de = await about('DE');
    const fr = await about('FR');

    const all = Object.fromEntries((await feed()).items.map((item: { id: string; icp: unknown }) => [item.id, item.icp])) as Record<string, { outcome: string; results: Array<{ name: string; outcome: string }> }>;
    expect(all[de]!.outcome).toBe('match');
    // The French ICP excludes an industry nothing records, so it cannot say match.
    expect(all[fr]!.outcome).toBe('unknown');
    expect(all[fr]!.results.map((result) => [result.name, result.outcome])).toEqual([['Germany', 'no_match'], ['France', 'unknown']]);

    const selected = (await feed(`?icpId=${france}`)).items.find((item: { id: string }) => item.id === fr);
    expect(selected.icp.results).toEqual([
      {
        id: france, name: 'France', outcome: 'unknown',
        reasons: [
          { field: 'countries', rule: 'required', outcome: 'match', wanted: ['FR'], found: ['FR'], explanation: 'Wanted company country: FR' },
          { field: 'industries', rule: 'exclusion', outcome: 'unknown', wanted: ['Resellers'], found: [], explanation: 'No industry is recorded, so the exclusion cannot be checked' },
        ],
      },
    ]);
    expect(await ids(`?icpId=${germany}&icpMatch=match`)).toEqual([de]);
    expect(await ids(`?icpId=${germany}&icpMatch=no_match`)).toEqual([fr]);
    expect(await ids(`?icpId=${france}&icpMatch=unknown`)).toEqual([fr]);
  });

  it('pages a filtered list by date', async () => {
    await icp({ countries: ['DE'] });
    const wanted = [await about('DE'), await about('DE', { eventDate: daysAgo(3) })];
    await about('FR', { eventDate: daysAgo(2) });
    const first = await feed('?icpMatch=match&limit=1');
    const second = await feed(`?icpMatch=match&limit=1&cursor=${first.nextCursor}`);
    expect([...first.items, ...second.items].map((item: { id: string }) => item.id)).toEqual(wanted);
    expect(second.nextCursor).toBeNull();
  });

  it('matches the country of a linked company, never that of the event', async () => {
    await icp({ countries: ['DE'] });
    const id = await signal({ country: 'DE' });
    const unlinked = (await feed()).items[0].icp;
    expect(unlinked.outcome).toBe('unknown');
    expect(unlinked.results[0].reasons[0]).toMatchObject({ found: [], explanation: 'No company country is recorded' });
    await call('POST', `/signals/${id}/convert`, { name: 'Synthetic SAS', country: 'FR' });
    expect((await feed()).items[0].icp.results[0].reasons[0].found).toEqual(['FR']);
    expect((await feed()).items[0].icp.outcome).toBe('no_match');
    // The event country is still its own filter.
    expect(await ids('?country=DE')).toEqual([id]);
  });

  it('is unknown for a company with no country', async () => {
    await icp({ countries: ['DE'] });
    const id = await signal({ country: 'DE' });
    await call('POST', `/signals/${id}/convert`, { name: 'Synthetic AG' });
    expect((await feed()).items[0].icp.outcome).toBe('unknown');
  });

  it('keeps ICPs inside their workspace', async () => {
    const foreign = await icp({ countries: ['DE'] }, 'Other', b);
    await signal({ country: 'DE' });
    expect((await call('GET', `/signals?icpId=${foreign}`)).status).toBe(404);
    expect((await feed()).items[0].icp).toEqual({ outcome: 'unknown', results: [] });
  });
});
