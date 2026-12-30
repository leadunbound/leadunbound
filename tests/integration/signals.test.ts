import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

const TABLES = ['signal_sources', 'signals', 'signal_sightings', 'companies', 'company_sources', 'signal_companies', 'retention_settings'] as const;

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
});
afterEach(async () => {
  await worker?.queue.obliterate({ force: true });
  await worker?.aiQueue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

async function source(name = 'Entered by hand', tenant = a) {
  const response = await tenant.owner.request('POST', `${base(tenant)}/sources`, { name, kind: 'manual' });
  expect(response.status).toBe(201);
  return response.body.id as string;
}

let sequence = 0;
const event = (sourceId: string, more: Record<string, unknown> = {}) => {
  sequence++;
  return { sourceId, title: `Expansion ${sequence}`, url: `https://news.example.test/${sequence}`, excerpt: `Synthetic excerpt ${sequence}`, ...more };
};
async function signal(sourceId: string, more: Record<string, unknown> = {}) {
  const response = await call('POST', '/signals', event(sourceId, more));
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body as { id: string } & Record<string, unknown>;
}
const list = async (query = '') => (await call('GET', `/signals${query}`)).body.items as Array<{ id: string; title: string }>;
const ids = async (query = '') => (await list(query)).map((item) => item.id);
const count = async (table: (typeof TABLES)[number]) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);
const purge = () => admin('SELECT signal_purge_expired(500)');

describe('signals', () => {
  it('are recorded with their original source and listed without any AI provider', async () => {
    const sourceId = await source();
    const created = await signal(sourceId, { type: 'hiring', eventDate: daysAgo(2), country: 'DE', language: 'de' });
    expect(created).toMatchObject({
      type: 'hiring', firstOrigin: 'manual', state: 'new', country: 'DE', countrySource: 'entered', language: 'de', languageSource: 'entered',
      sources: [{ sourceId, sourceName: 'Entered by hand', origin: 'manual', url: created.url }],
      companies: [],
    });
    expect(created.url).toMatch(/^https:\/\/news\.example\.test\//);
    expect(Date.parse(created.expiresAt as string)).toBeGreaterThan(Date.now() + 177 * 86_400_000);
    expect(await ids()).toEqual([created.id]);
    expect((await call('GET', `/signals/${created.id}`, undefined, member)).body).toMatchObject({ id: created.id });
  });

  it('keep unknown values unknown', async () => {
    const created = await signal(await source());
    expect(created).toMatchObject({ type: null, eventDate: null, country: null, countrySource: null, language: null, languageSource: null });
  });

  it('show the same event once and keep every source', async () => {
    const first = await source();
    const second = await source('Second source');
    const body = event(first, { externalId: 'n-1' });
    const created = await call('POST', '/signals', body);
    const byId = await call('POST', '/signals', { ...body, url: 'https://news.example.test/moved', excerpt: 'changed' });
    const byUrl = await call('POST', '/signals', { sourceId: second, title: body.title.toUpperCase(), url: `${body.url}?utm_source=mail#section` });
    const byContent = await call('POST', '/signals', { sourceId: second, title: `  ${body.title} `, url: 'https://mirror.example.test/x', excerpt: `${body.excerpt}\n` });
    expect([created.status, byId.status, byUrl.status, byContent.status]).toEqual([201, 200, 200, 200]);
    expect(new Set([byId.body.id, byUrl.body.id, byContent.body.id])).toEqual(new Set([created.body.id]));
    expect(await list()).toHaveLength(1);
    expect(byContent.body).toMatchObject({ title: body.title, url: body.url });
    expect(byContent.body.sources.map((entry: { url: string }) => entry.url).sort()).toEqual([body.url, 'https://mirror.example.test/x', 'https://news.example.test/moved', body.url].sort());
    // The same report from the same source again adds nothing.
    await call('POST', '/signals', body);
    expect(await count('signal_sightings')).toBe(4);
  });

  it('keep the items of a listing page apart, and the first report as recorded', async () => {
    const sourceId = await source();
    const url = 'https://jobs.example.test/careers';
    const welder = await signal(sourceId, { url, title: 'We are hiring', excerpt: 'A welder.' });
    await signal(sourceId, { url, title: 'We are hiring', excerpt: 'A driver.' });
    await signal(sourceId, { url, title: 'We open a plant', excerpt: undefined });
    expect((await call('POST', '/signals', { sourceId, url, title: 'We are hiring', excerpt: 'A welder.' })).status).toBe(200);
    expect(await count('signals')).toBe(3);
    expect((await call('GET', `/signals/${welder.id}`)).body).toMatchObject({ title: 'We are hiring', excerpt: 'A welder.', firstOrigin: 'manual' });
  });

  it('keep two ids of one source apart, and scope an id to its source', async () => {
    const first = await source();
    const second = await source('Second source');
    const body = event(first, { externalId: '1' });
    expect((await call('POST', '/signals', body)).status).toBe(201);
    expect((await call('POST', '/signals', { ...body, externalId: '2' })).status).toBe(201);
    const elsewhere = await call('POST', '/signals', event(second, { externalId: '1' }));
    expect(elsewhere.status).toBe(201);
    expect(await count('signals')).toBe(3);
  });

  it('match an address with its title after the excerpt has expired, but not other text', async () => {
    const body = event(await source());
    const { id } = (await call('POST', '/signals', body)).body;
    await admin("UPDATE signals SET retrieved_at = now() - interval '91 days'");
    await purge();
    expect((await call('POST', '/signals', body)).body.id).toBe(id);
    expect((await call('POST', '/signals', { ...body, excerpt: 'Something else.' })).status).toBe(201);
  });

  it('do not merge different events that only share a title', async () => {
    const sourceId = await source();
    await signal(sourceId, { title: 'We are hiring', excerpt: undefined });
    await signal(sourceId, { title: 'We are hiring', excerpt: undefined });
    expect(await list()).toHaveLength(2);
  });

  it('are recorded once when the same event arrives at the same moment', async () => {
    const body = event(await source());
    const answers = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/signals', body)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await count('signals')).toBe(1);
  });

  it.each([
    ['a script address', { url: 'javascript:alert(1)' }], ['a file address', { url: 'file:///etc/passwd' }],
    ['credentials in the address', { url: 'https://user:secret@example.test/' }], ['no address', { url: undefined }],
    ['no title', { title: '  ' }], ['a NUL character', { title: 'a\u0000b' }], ['a long excerpt', { excerpt: 'x'.repeat(2001) }],
    ['an unknown type', { type: 'gossip' }], ['a country name', { country: 'Germany' }], ['a language name', { language: 'German' }],
    ['a country source without a country', { countrySource: 'stated' }], ['an origin', { firstOrigin: 'discovered' }],
    ['a date that is not one', { eventDate: 'yesterday' }], ['an unknown source', { sourceId: '00000000-0000-4000-8000-000000000000' }],
  ])('are refused with %s', async (_name, change) => {
    const response = await call('POST', '/signals', { ...event(await source()), ...change });
    expect([404, 422]).toContain(response.status);
    expect(await count('signals')).toBe(0);
  });

  it('are refused when already past their retention period', async () => {
    const response = await call('POST', '/signals', event(await source(), { eventDate: daysAgo(181) }));
    expect([response.status, response.body.error.code]).toEqual([409, 'past_retention']);
  });
});

describe('filters', () => {
  it('select by type, source, country, language, date, state and text, newest first', async () => {
    const one = await source();
    const two = await source('Two');
    const german = await signal(one, { title: 'Müller eröffnet in Zürich', type: 'expansion', country: 'DE', language: 'de', eventDate: daysAgo(30) });
    const french = await signal(one, { title: 'Société Générale recrute', type: 'hiring', country: 'FR', language: 'fr', eventDate: daysAgo(20) });
    const polish = await signal(two, { title: 'Łódź: 100% wzrost zatrudnienia', eventDate: daysAgo(10) });
    expect(await ids()).toEqual([polish.id, french.id, german.id]);
    expect(german.title).toBe('Müller eröffnet in Zürich');
    expect(await ids('?type=hiring')).toEqual([french.id]);
    expect(await ids(`?sourceId=${two}`)).toEqual([polish.id]);
    expect(await ids('?country=DE')).toEqual([german.id]);
    expect(await ids('?country=unknown')).toEqual([polish.id]);
    expect(await ids('?language=fr')).toEqual([french.id]);
    expect(await ids('?language=unknown')).toEqual([polish.id]);
    expect(await ids(`?from=${daysAgo(25)}&to=${daysAgo(15)}`)).toEqual([french.id]);
    const day = daysAgo(20).slice(0, 10);
    expect(await ids(`?from=${day}&to=${day}`)).toEqual([french.id]);
    expect(await ids(`?q=${encodeURIComponent('MÜLLER')}`)).toEqual([german.id]);
    expect(await ids(`?q=${encodeURIComponent('łódź')}`)).toEqual([polish.id]);
    expect(await ids(`?q=${encodeURIComponent('%')}`)).toEqual([polish.id]);
    expect(await ids('?q=_')).toEqual([]);
    expect((await call('GET', '/signals?country=Germany')).status).toBe(422);
  });

  it('page with a cursor without gaps or repeats', async () => {
    const sourceId = await source();
    const date = daysAgo(5);
    const made = [];
    for (let i = 0; i < 5; i++) made.push((await signal(sourceId, { eventDate: date })).id);
    const seen: string[] = [];
    let cursor = '';
    do {
      const page = (await call('GET', `/signals?limit=2${cursor}`)).body;
      seen.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : '';
    } while (cursor);
    expect([...seen].sort()).toEqual([...made].sort());
    expect((await call('GET', '/signals?cursor=nonsense')).status).toBe(422);
  });
});

describe('save, dismiss and convert', () => {
  it('a dismissed signal does not return, also when fetched again', async () => {
    const body = event(await source());
    const { id } = (await call('POST', '/signals', body)).body;
    expect((await call('PUT', `/signals/${id}/state`, { state: 'dismissed' })).status).toBe(422);
    const dismissed = await call('PUT', `/signals/${id}/state`, { state: 'dismissed', reason: 'industry' }, member);
    expect(dismissed.body).toMatchObject({ state: 'dismissed', dismissReason: 'industry' });
    expect(await ids()).toEqual([]);
    expect((await call('POST', '/signals', body)).body).toMatchObject({ id, state: 'dismissed' });
    expect(await ids()).toEqual([]);
    expect(await ids('?state=dismissed')).toEqual([id]);
    await call('PUT', `/signals/${id}/state`, { state: 'saved' });
    await call('PUT', `/signals/${id}/state`, { state: 'new' });
    const decisions = await admin<{ action: string }>("SELECT action FROM audit_logs WHERE target_id = $1 AND action <> 'signal.created' ORDER BY created_at", [id]);
    expect(decisions.map((row) => row.action)).toEqual(['signal.dismissed', 'signal.saved', 'signal.reopened']);
  });

  it('keeps a saved signal longer, and unsaving ends that', async () => {
    const { id } = await signal(await source());
    const saved = (await call('PUT', `/signals/${id}/state`, { state: 'saved' })).body;
    expect(Date.parse(saved.expiresAt)).toBeGreaterThan(Date.now() + 720 * 86_400_000);
    expect(await ids('?state=saved')).toEqual([id]);
    const unsaved = (await call('PUT', `/signals/${id}/state`, { state: 'new' })).body;
    expect(Date.parse(unsaved.expiresAt)).toBeLessThan(Date.now() + 181 * 86_400_000);
  });

  it('creates or links a company, attaching the signal as evidence, and no contact', async () => {
    const sourceId = await source();
    const first = await signal(sourceId, { country: 'DE' });
    const second = await signal(sourceId);
    const converted = await call('POST', `/signals/${first.id}/convert`, { name: 'Müller GmbH', domain: 'WWW.Müller.example', country: 'DE', language: 'de' }, member);
    expect(converted.status).toBe(201);
    expect(converted.body).toMatchObject({
      name: 'Müller GmbH', domain: 'xn--mller-kva.example', firstOrigin: 'manual', country: 'DE', countrySource: 'entered', language: 'de',
      signals: [{ id: first.id, matchMethod: 'new', identity: 'confirmed' }],
    });
    const byDomain = await call('POST', `/signals/${second.id}/convert`, { name: 'Mueller', domain: 'müller.example' });
    expect([byDomain.status, byDomain.body.id]).toEqual([200, converted.body.id]);
    expect(byDomain.body.signals).toContainEqual(expect.objectContaining({ id: second.id, matchMethod: 'domain', identity: 'unconfirmed' }));
    const again = await call('POST', `/signals/${second.id}/convert`, { companyId: converted.body.id });
    expect([again.status, again.body.signals.length]).toEqual([200, 2]);
    expect(await count('companies')).toBe(1);
    expect((await call('GET', '/companies?country=DE')).body.items.map((item: { id: string }) => item.id)).toEqual([converted.body.id]);
    expect((await call('GET', `/companies/${converted.body.id}`, undefined, member)).body.signals).toHaveLength(2);
    expect(await ids('?state=converted')).toHaveLength(2);
    expect(await admin('SELECT 1 FROM contacts')).toEqual([]);
  });

  it('asks before making a second company of the same name', async () => {
    const sourceId = await source();
    const [one, two] = [await signal(sourceId), await signal(sourceId)];
    const made = (await call('POST', `/signals/${one.id}/convert`, { name: 'Société Exemple', country: 'FR' })).body;
    const asked = await call('POST', `/signals/${two.id}/convert`, { name: '  société   EXEMPLE ' });
    expect([asked.status, asked.body.error.code]).toEqual([409, 'possible_duplicate']);
    expect(asked.body.error.message).toContain(made.id);
    expect((await call('POST', `/signals/${two.id}/convert`, { name: 'Société Exemple', country: 'BE' })).status).toBe(201);
    expect((await call('POST', `/signals/${two.id}/convert`, { name: 'Société Exemple', confirmNew: true })).status).toBe(201);
    expect(await count('companies')).toBe(3);
  });
});

describe('access', () => {
  it('lets Members triage but not manage sources, retention or deletion', async () => {
    const sourceId = await source();
    const { id } = await signal(sourceId);
    const company = (await call('POST', `/signals/${id}/convert`, { name: 'Exemple' })).body;
    for (const [method, path, body] of [
      ['POST', '/sources', { name: 'x', kind: 'manual' }], ['GET', '/retention', undefined], ['PUT', '/retention', { signalDays: 10 }],
      ['DELETE', `/signals/${id}`, undefined], ['DELETE', `/companies/${company.id}`, undefined],
    ] as const) {
      expect((await call(method, path, body, member)).status, `${method} ${path}`).toBe(403);
    }
    expect((await call('GET', '/sources', undefined, member)).status).toBe(200);
    expect((await call('POST', '/signals', event(sourceId), member)).status).toBe(201);
    expect((await call('DELETE', `/signals/${id}`)).status).toBe(204);
    expect((await call('DELETE', `/companies/${company.id}`)).status).toBe(204);
    expect((await call('GET', `/signals/${id}`)).status).toBe(404);
    const actions = (await admin<{ action: string }>("SELECT DISTINCT action FROM audit_logs WHERE action ~ '^(signal|company|source)\\.' ORDER BY action")).map((row) => row.action);
    expect(actions).toEqual(['company.created', 'company.deleted', 'signal.converted', 'signal.created', 'signal.deleted', 'source.created']);
  });

  it('keeps one workspace out of another through the API', async () => {
    const sourceId = await source();
    const { id } = await signal(sourceId);
    const company = (await call('POST', `/signals/${id}/convert`, { name: 'Exemple', domain: 'exemple.example' })).body;
    for (const [method, path, body] of [
      ['GET', `/signals/${id}`, undefined], ['PUT', `/signals/${id}/state`, { state: 'saved' }], ['POST', `/signals/${id}/convert`, { name: 'x' }],
      ['DELETE', `/signals/${id}`, undefined], ['GET', `/companies/${company.id}`, undefined], ['DELETE', `/companies/${company.id}`, undefined],
    ] as const) {
      // Through A's workspace B is not a member; through B's the identifiers do not exist.
      expect((await b.owner.request(method, `${base()}${path}`, body)).status, `${method} ${path} as A`).toBe(404);
      expect((await b.owner.request(method, `${base(b)}${path}`, body)).status, `${method} ${path} in B`).toBe(404);
    }
    for (const path of ['/signals', '/companies', '/sources']) expect((await b.owner.request('GET', `${base(b)}${path}`)).body.items).toEqual([]);
    // B cannot report into A's source, nor attach its own signal to A's company, and learns nothing from a duplicate.
    expect((await b.owner.request('POST', `${base(b)}/signals`, event(sourceId))).status).toBe(404);
    const own = await b.owner.request('POST', `${base(b)}/signals`, { ...event(await source('B', b)), url: (await call('GET', `/signals/${id}`)).body.url });
    expect(own.status).toBe(201);
    expect((await b.owner.request('POST', `${base(b)}/signals/${own.body.id}/convert`, { companyId: company.id })).status).toBe(404);
    const theirs = await b.owner.request('POST', `${base(b)}/signals/${own.body.id}/convert`, { name: 'Exemple', domain: 'exemple.example' });
    expect([theirs.status, theirs.body.id === company.id]).toEqual([201, false]);
  });

  async function asRole(url: string, userId: string, workspaceId: string, sql: string) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [workspaceId, userId]);
      return (await client.query(sql)).rowCount;
    } finally {
      await client.end();
    }
  }

  it('is enforced by the database as well', async () => {
    const sourceId = await source();
    const { id } = await signal(sourceId);
    await call('POST', `/signals/${id}/convert`, { name: 'Exemple' });
    await call('PUT', '/retention', { signalDays: 100, confirmation: 'delete' });
    for (const table of TABLES) {
      expect(await asRole(urls.app, a.userId, a.workspaceId, `SELECT 1 FROM ${table}`), table).toBeGreaterThan(0);
      expect(await asRole(urls.app, b.userId, b.workspaceId, `SELECT 1 FROM ${table}`), table).toBe(0);
      // PG-08: the worker may name four of the tables, and sees no row of them without a running TED fetch.
      const worker = asRole(urls.worker, a.userId, a.workspaceId, `SELECT 1 FROM ${table}`);
      if (['signal_sources', 'signals', 'signal_sightings', 'retention_settings'].includes(table)) expect(await worker, table).toBe(0);
      else await expect(worker, table).rejects.toThrow(/permission denied/);
    }
    const memberId = (await admin<{ user_id: string }>("SELECT user_id FROM memberships WHERE role = 'member'"))[0]!.user_id;
    await expect(asRole(urls.app, memberId, a.workspaceId, `INSERT INTO signal_sources (id, workspace_id, kind, name) VALUES (gen_random_uuid(), '${a.workspaceId}', 'manual', 'x')`)).rejects.toThrow(/row-level security/);
    expect(await asRole(urls.app, memberId, a.workspaceId, 'DELETE FROM signals')).toBe(0);
    await expect(asRole(urls.app, b.userId, b.workspaceId, `INSERT INTO signal_companies (workspace_id, signal_id, company_id, match_method, identity) SELECT '${b.workspaceId}', '${id}', gen_random_uuid(), 'new', 'confirmed'`)).rejects.toThrow(/foreign key/);
  });

  it('never lets a first origin change', async () => {
    const { id } = await signal(await source());
    await call('POST', `/signals/${id}/convert`, { name: 'Exemple' });
    for (const table of ['signals', 'companies']) {
      await expect(admin(`UPDATE ${table} SET first_origin = 'discovered'`), table).rejects.toThrow(/first origin/);
      await expect(asRole(urls.app, a.userId, a.workspaceId, `UPDATE ${table} SET first_origin = 'discovered'`), table).rejects.toThrow(/permission denied/);
    }
  });
});

describe('retention', () => {
  const age = (table: string, column: string, interval: string) => admin(`UPDATE ${table} SET ${column} = now() - interval '${interval}'`);

  it('starts at the approved periods, which may only be shortened', async () => {
    const defaults = { excerptDays: 90, signalDays: 180, keptSignalMonths: 24, companyMonths: 24, contactMonths: 12, processingRecordMonths: 36 };
    expect((await call('GET', '/retention')).body).toEqual(defaults);
    for (const change of [{ excerptDays: 91 }, { signalDays: 181 }, { keptSignalMonths: 25 }, { companyMonths: 25 }, { excerptDays: 0 }, {}]) {
      expect((await call('PUT', '/retention', change)).status, JSON.stringify(change)).toBe(422);
    }
    expect((await call('PUT', '/retention', { signalDays: 30, confirmation: 'delete' })).body).toEqual({ ...defaults, signalDays: 30 });
  });

  it('asks for the typed confirmation before a period is shortened, and deletes nothing without it', async () => {
    await signal(await source());
    await age('signals', 'dated_at', '40 days');
    for (const extra of [{}, { confirmation: 'yes' }]) {
      const refused = await call('PUT', '/retention', { signalDays: 30, ...extra });
      expect([409, 422]).toContain(refused.status);
    }
    const asked = await call('PUT', '/retention', { signalDays: 30, companyMonths: 24 });
    expect([asked.status, asked.body.error.code]).toEqual([409, 'confirmation_required']);
    expect(asked.body.error.message).toContain('signalDays');
    expect(asked.body.error.message).not.toContain('companyMonths');
    expect((await call('PUT', '/retention', { confirmation: 'delete' })).status).toBe(422);
    await purge();
    expect(await count('signals')).toBe(1);
    expect((await call('PUT', '/retention', { signalDays: 30, confirmation: 'delete' })).status).toBe(200);
    // Lengthening or keeping a period deletes nothing, so nothing is asked.
    expect((await call('PUT', '/retention', { signalDays: 180 })).status).toBe(200);
    expect((await call('PUT', '/retention', { signalDays: 180 })).status).toBe(200);
  });

  it('renews a saved or converted signal only when it is saved again', async () => {
    const { id } = await signal(await source());
    const keptAt = async () => (await admin<{ kept_at: Date }>('SELECT kept_at FROM signals'))[0]!.kept_at.getTime();
    const convert = () => call('POST', `/signals/${id}/convert`, { name: 'Exemple', confirmNew: false });
    await call('PUT', `/signals/${id}/state`, { state: 'saved' });
    await age('signals', 'kept_at', '10 months');
    const started = await keptAt();
    const company = (await convert()).body;
    await call('POST', `/signals/${id}/convert`, { companyId: company.id });
    await call('PUT', `/signals/${id}/state`, { state: 'dismissed', reason: 'other' });
    await call('PUT', `/signals/${id}/state`, { state: 'new' });
    expect(await keptAt()).toBe(started);
    await call('PUT', `/signals/${id}/state`, { state: 'saved' });
    expect(await keptAt()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('counts saving, converting and reopening as company activity, and dismissing alone not', async () => {
    const { id } = await signal(await source());
    const company = (await call('POST', `/signals/${id}/convert`, { name: 'Exemple' })).body;
    const activeAfter = async (work: () => Promise<unknown>) => {
      await age('companies', 'last_activity_at', '10 months');
      await work();
      return (await admin<{ recent: boolean }>("SELECT last_activity_at > now() - interval '1 minute' AS recent FROM companies"))[0]!.recent;
    };
    const state = (body: Record<string, string>) => () => call('PUT', `/signals/${id}/state`, body);
    expect(await activeAfter(state({ state: 'dismissed', reason: 'other' }))).toBe(false);
    expect(await activeAfter(state({ state: 'new' }))).toBe(true);
    expect(await activeAfter(state({ state: 'new' }))).toBe(false);
    expect(await activeAfter(state({ state: 'saved' }))).toBe(true);
    expect(await activeAfter(() => call('POST', `/signals/${id}/convert`, { companyId: company.id }))).toBe(true);
  });

  it('removes excerpt text after its period and keeps the address, date and hash', async () => {
    const body = event(await source());
    const { id } = (await call('POST', '/signals', body)).body;
    await age('signals', 'retrieved_at', '89 days');
    await purge();
    expect((await call('GET', `/signals/${id}`)).body.excerpt).toBe(body.excerpt);
    await age('signals', 'retrieved_at', '90 days');
    await purge();
    const [row] = await admin('SELECT excerpt, url, content_hash, retrieved_at FROM signals');
    expect(row).toMatchObject({ excerpt: null, url: body.url });
    expect(row!.content_hash).toBeTruthy();
    // Seen again, the text does not come back.
    expect((await call('POST', '/signals', body)).body).toMatchObject({ id, excerpt: null });
  });

  it('deletes unsaved signals after 180 days and saved or converted ones 24 months after the last action', async () => {
    const sourceId = await source();
    const plain = await signal(sourceId);
    const dismissed = await signal(sourceId);
    const saved = await signal(sourceId);
    const converted = await signal(sourceId);
    await call('PUT', `/signals/${dismissed.id}/state`, { state: 'dismissed', reason: 'other' });
    await call('PUT', `/signals/${saved.id}/state`, { state: 'saved' });
    await call('POST', `/signals/${converted.id}/convert`, { name: 'Exemple' });
    await age('signals', 'dated_at', '180 days');
    await purge();
    expect((await admin<{ id: string }>('SELECT id FROM signals')).map((row) => row.id).sort()).toEqual([saved.id, converted.id].sort());
    expect([plain.id, await count('signal_sightings')]).toEqual([plain.id, 2]);
    await age('signals', 'kept_at', '23 months');
    await purge();
    expect(await count('signals')).toBe(2);
    await call('PUT', `/signals/${saved.id}/state`, { state: 'saved' }); // re-confirmed
    await age('signals', 'kept_at', '24 months');
    await admin("UPDATE signals SET kept_at = now() WHERE id = $1", [saved.id]);
    await purge();
    expect((await admin<{ id: string }>('SELECT id FROM signals')).map((row) => row.id)).toEqual([saved.id]);
    // The company is not the signal's: it has its own period.
    expect([await count('companies'), await count('signal_companies'), await count('company_sources')]).toEqual([1, 0, 1]);
  });

  it('deletes a company with no activity for 24 months, and uses a shortened period', async () => {
    const { id } = await signal(await source());
    await call('POST', `/signals/${id}/convert`, { name: 'Exemple' });
    await age('companies', 'last_activity_at', '23 months');
    await purge();
    expect(await count('companies')).toBe(1);
    await call('PUT', `/signals/${id}/state`, { state: 'saved' });
    const [company] = await admin<{ recent: boolean }>("SELECT last_activity_at > now() - interval '1 minute' AS recent FROM companies");
    expect(company!.recent).toBe(true);
    await age('companies', 'last_activity_at', '2 months');
    await call('PUT', '/retention', { companyMonths: 1, confirmation: 'delete' });
    await purge();
    expect(await count('companies')).toBe(0);
  });

  it('is run by the worker, which can do nothing else with this data', async () => {
    await signal(await source());
    await age('signals', 'dated_at', '181 days');
    worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `jobs-${crypto.randomUUID()}`, aiQueueName: `ai-${crypto.randomUUID()}`, purgeMs: 3_600_000 });
    await worker.purge();
    expect(await count('signals')).toBe(0);
  });
});
