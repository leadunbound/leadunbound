/** PG-09: corrections of signals and companies by Owners and Admins. Synthetic records only. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let manager: Client;
let sourceId: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  manager = (await addMember(app, a.owner, a.workspaceId, 'a@example.test', 'admin')).client;
  sourceId = await source('Entered by hand');
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
async function source(name: string) {
  return (await call('POST', '/sources', { name, kind: 'manual' })).body.id as string;
}

const eventDate = new Date(Date.now() - 3 * 86_400_000).toISOString();
const report = (more: Record<string, unknown> = {}) => ({ sourceId, title: 'Synthetic plant opens', url: 'https://news.example.test/plant', eventDate, ...more });
async function signal(more: Record<string, unknown> = {}) {
  const response = await call('POST', '/signals', report(more));
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body;
}
async function company(signalId: string, more: Record<string, unknown>) {
  const response = await call('POST', `/signals/${signalId}/convert`, more);
  expect([response.status, response.body.error?.message]).toEqual([201, undefined]);
  return response.body;
}
const audits = async (action: string) => admin<{ actor_user_id: string; target_id: string }>(`SELECT actor_user_id, target_id FROM audit_logs WHERE action = '${action}'`);
const stored = async (table: 'signals' | 'companies', id: string) => (await admin<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = '${id}'`))[0]!;

describe('correcting a signal', () => {
  it('changes type, country and language, and keeps what was reported, its sources and its clock', async () => {
    const made = await signal({ type: 'hiring', country: 'DE', countrySource: 'stated', language: 'de' });
    const before = await stored('signals', made.id);
    const response = await call('PATCH', `/signals/${made.id}`, { type: 'expansion', country: 'AT', language: null }, manager);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      type: 'expansion', country: 'AT', countrySource: 'entered', language: null, languageSource: null,
      reported: { type: 'hiring', country: 'DE', countrySource: 'stated', language: 'de', languageSource: 'entered' },
      title: made.title, eventDate: made.eventDate, firstOrigin: made.firstOrigin, sources: made.sources, expiresAt: made.expiresAt,
    });
    const after = await stored('signals', made.id);
    for (const column of ['title', 'event_at', 'retrieved_at', 'dated_at', 'kept_at', 'content_hash', 'first_origin']) {
      expect(after[column], column).toEqual(before[column]);
    }
    expect(await audits('signal.corrected')).toEqual([{ actor_user_id: expect.any(String), target_id: made.id }]);
  });

  it('keeps the first reported value through a second correction, and records no change as none', async () => {
    const made = await signal({ country: 'DE' });
    await call('PATCH', `/signals/${made.id}`, { country: 'AT' });
    await call('PATCH', `/signals/${made.id}`, { country: 'CH' });
    const unchanged = await call('PATCH', `/signals/${made.id}`, { country: 'CH' });
    expect(unchanged.body.reported).toEqual({ country: 'DE', countrySource: 'entered' });
    expect(await audits('signal.corrected')).toHaveLength(2);
  });

  it('refuses title, event date, bad values, members and other workspaces', async () => {
    const made = await signal({ country: 'DE' });
    for (const body of [{ title: 'Other' }, { eventDate }, {}, { country: 'de' }, { type: 'rumour' }]) {
      expect((await call('PATCH', `/signals/${made.id}`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect((await call('PATCH', `/signals/${made.id}`, { country: 'AT' }, member)).status).toBe(403);
    expect((await call('PATCH', `/signals/${made.id}`, { country: 'AT' }, b.owner)).status).toBe(404);
    expect((await b.owner.request('PATCH', `${base(b)}/signals/${made.id}`, { country: 'AT' })).status).toBe(404);
    expect(await stored('signals', made.id)).toMatchObject({ country: 'DE', reported: null });
    expect(await audits('signal.corrected')).toEqual([]);
  });

  it('does not split the event when the same report arrives again', async () => {
    const other = await source('Second source');
    for (const [country, path] of [['DE', 'a'], [undefined, 'b']] as const) {
      const url = `https://news.example.test/${path}`;
      const made = await signal({ url, title: `Opening ${path}`, ...(country ? { country } : {}) });
      await call('PATCH', `/signals/${made.id}`, { country: 'FR' });
      // As first reported, as corrected, and from another source.
      for (const again of [country, 'FR']) {
        const response = await call('POST', '/signals', report({ sourceId: other, url, title: `Opening ${path}`, ...(again ? { country: again } : {}) }));
        expect([response.status, response.body.id, response.body.country]).toEqual([200, made.id, 'FR']);
      }
    }
    // A third country is still a different event, as before.
    const third = await call('POST', '/signals', report({ sourceId: other, url: 'https://news.example.test/a', title: 'Opening a', country: 'AT' }));
    expect(third.status).toBe(201);
  });

  it('loses the reported values with the source that gave them', async () => {
    const other = await source('Second source');
    const made = await signal({ country: 'DE' });
    await call('POST', '/signals', report({ sourceId: other, country: 'DE' }));
    await call('PATCH', `/signals/${made.id}`, { country: 'FR' });
    expect((await call('DELETE', `/sources/${sourceId}?confirmation=delete`)).status).toBe(200);
    expect(await stored('signals', made.id)).toMatchObject({ country: null, reported: null });
  });
});

describe('correcting a company', () => {
  it('changes name, domain, country and language, and keeps its origin and activity', async () => {
    const made = await company((await signal()).id, { name: 'Synthetc GmbH', country: 'DE' });
    const before = await stored('companies', made.id);
    const response = await call('PATCH', `/companies/${made.id}`, { name: 'Synthetic GmbH', domain: 'www.Synthetic.example', country: 'AT', language: 'de' }, manager);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      name: 'Synthetic GmbH', domain: 'synthetic.example', country: 'AT', countrySource: 'entered', language: 'de', languageSource: 'entered',
      firstOrigin: made.firstOrigin, lastActivityAt: made.lastActivityAt, sources: made.sources,
    });
    const after = await stored('companies', made.id);
    expect(after).toMatchObject({ name_key: 'synthetic gmbh', first_origin: before.first_origin, last_activity_at: before.last_activity_at });
    expect(await audits('company.corrected')).toEqual([{ actor_user_id: expect.any(String), target_id: made.id }]);
    await call('PATCH', `/companies/${made.id}`, { name: 'Synthetic GmbH' });
    expect(await audits('company.corrected')).toHaveLength(1);
  });

  it('keeps the duplicate rules', async () => {
    const first = await company((await signal()).id, { name: 'Alpha', domain: 'alpha.example', country: 'DE' });
    const second = await company((await signal({ title: 'Other event', url: 'https://news.example.test/other' })).id, { name: 'Beta', country: 'FR' });
    expect((await call('PATCH', `/companies/${second.id}`, { domain: 'alpha.example' })).body.error.code).toBe('domain_in_use');
    // The same name in another country is another company; in the same country a person decides.
    expect((await call('PATCH', `/companies/${second.id}`, { name: 'alpha' })).status).toBe(200);
    const clash = await call('PATCH', `/companies/${second.id}`, { country: 'DE' });
    expect([clash.status, clash.body.error.code]).toEqual([409, 'possible_duplicate']);
    expect(clash.body.error.message).toContain(first.id);
    expect((await call('PATCH', `/companies/${second.id}`, { country: 'DE', confirmNew: true })).status).toBe(200);
  });

  it('refuses members and other workspaces', async () => {
    const made = await company((await signal()).id, { name: 'Alpha' });
    expect((await call('PATCH', `/companies/${made.id}`, { name: 'Beta' }, member)).status).toBe(403);
    expect((await call('PATCH', `/companies/${made.id}`, { name: 'Beta' }, b.owner)).status).toBe(404);
    expect((await b.owner.request('PATCH', `${base(b)}/companies/${made.id}`, { name: 'Beta' })).status).toBe(404);
    expect(await stored('companies', made.id)).toMatchObject({ name: 'Alpha' });
  });

  it('is refused to a member by the database too', async () => {
    const made = await company((await signal()).id, { name: 'Alpha' });
    const users = await admin<{ id: string; email: string }>('SELECT id, email FROM users');
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      const as = async (email: string, sql: string) => {
        await client.query('BEGIN');
        try {
          await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)", [users.find((user) => user.email === email)!.id, a.workspaceId]);
          return (await client.query(sql)).rowCount;
        } finally {
          await client.query('ROLLBACK');
        }
      };
      await expect(as('m@example.test', `UPDATE companies SET name = 'Beta' WHERE id = '${made.id}'`)).rejects.toThrow('only Owners and Admins');
      await expect(as('m@example.test', `UPDATE signals SET reported = '{}' `)).rejects.toThrow('only Owners and Admins');
      expect(await as('a@example.test', `UPDATE companies SET name = 'Beta' WHERE id = '${made.id}'`)).toBe(1);
      expect(await as('m@example.test', `UPDATE companies SET last_activity_at = now() WHERE id = '${made.id}'`)).toBe(1);
    } finally {
      await client.end();
    }
  });
});
