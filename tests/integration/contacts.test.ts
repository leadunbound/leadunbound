/** SF-13: contacts, processing records, lists, retention and privacy requests. Synthetic people only. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let source: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  source = await makeSource(a);
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const makeSource = async (tenant: Tenant, kind = 'manual') => (await tenant.owner.request('POST', `${base(tenant)}/sources`, { name: `Source ${kind}`, kind })).body.id as string;
const person = (more: Record<string, unknown> = {}) => ({ sourceId: source, basis: 'legitimate_interests', email: 'Ada@Example.test', firstName: 'Ada', ...more });
const create = (more: Record<string, unknown> = {}, client: Client = a.owner) => call('POST', '/contacts', person(more), client);
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);
async function asWorker(sql: string) {
  const client = new pg.Client({ connectionString: urls.worker });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

describe('recording a contact', () => {
  it('stores what was given, unverified, with a processing record', async () => {
    const created = await create({ collectedOn: new Date().toISOString().slice(0, 10) }, member);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      email: 'ada@example.test', firstName: 'Ada', lastName: null, jobTitle: null, companyId: null, country: null, language: null,
      verification: 'unverified', firstOrigin: 'manual', collectedAt: expect.any(String), retentionUntil: expect.any(String),
    });
    const detail = (await call('GET', `/contacts/${created.body.id}`)).body;
    expect(detail.processing).toEqual([
      expect.objectContaining({ basis: 'legitimate_interests', origin: 'manual', sourceId: source, recordedBy: expect.any(String) }),
    ]);
    expect(await count('companies')).toBe(0);
  });

  it('records where a country and a language came from (CR-002 N11)', async () => {
    const plain = (await create()).body;
    expect(plain).toMatchObject({ country: null, countrySource: null, language: null, languageSource: null });
    const placed = (await create({ email: 'b@example.test', country: 'de', language: 'DE', languageSource: 'stated' })).body;
    expect(placed).toMatchObject({ country: 'DE', countrySource: 'entered', language: 'de', languageSource: 'stated' });
    expect((await create({ email: 'c@example.test', countrySource: 'stated' })).status).toBe(422);

    // A correction is a person's entry; a field left as it was keeps its source.
    const corrected = (await call('PATCH', `/contacts/${placed.id}`, { country: 'AT', language: 'de' })).body;
    expect(corrected).toMatchObject({ country: 'AT', countrySource: 'entered', language: 'de', languageSource: 'stated' });
    const cleared = (await call('PATCH', `/contacts/${placed.id}`, { language: null })).body;
    expect(cleared).toMatchObject({ language: null, languageSource: null, countrySource: 'entered' });
    expect((await call('GET', `/contacts/${placed.id}/export`)).body).toMatchObject({ countrySource: 'entered' });
    await expect(admin("UPDATE contacts SET language_source = 'stated' WHERE id = $1", [placed.id])).rejects.toThrow(/contacts_language_source/);
  });

  it('keeps one contact per address, and every later source beside the first', async () => {
    const first = (await create()).body;
    const other = (await call('POST', '/sources', { name: 'Second', kind: 'manual' })).body.id as string;
    const again = await create({ email: 'ADA@example.TEST', sourceId: other, firstName: 'Changed', basis: 'consent' });
    expect([again.status, again.body.id, again.body.firstName]).toEqual([200, first.id, 'Ada']);
    await create({ sourceId: other, basis: 'consent' });
    const detail = (await call('GET', `/contacts/${first.id}`)).body;
    expect(detail.processing.map((record: { sourceId: string }) => record.sourceId)).toEqual([source, other]);
    await expect(admin("UPDATE contacts SET first_origin = 'imported'")).rejects.toThrow(/first origin/);
    expect(await count('contacts')).toBe(1);
  });

  it('guesses nothing and refuses what is incomplete', async () => {
    const ted = await makeSource(a, 'ted');
    for (const body of [
      { email: undefined, firstName: undefined },
      { email: 'not-an-address' },
      { basis: 'because' },
      { basis: undefined },
      { sourceId: undefined },
      { sourceId: ted },
      { country: 'Germany' },
      { verification: 'provider_verified' },
      { collectedOn: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) },
    ]) {
      expect((await create(body)).status, JSON.stringify(body)).toBe(422);
    }
    expect((await create({ collectedOn: '2000-01-01' })).body.error.code).toBe('past_retention');
    const named = await create({ email: undefined, lastName: 'Lovelace' });
    expect([named.status, named.body.email]).toEqual([201, null]);
  });

  it('refuses a blocked address or domain, however it is spelled', async () => {
    await call('POST', '/suppressions', { kind: 'email', value: 'ada@example.test' });
    await call('POST', '/suppressions', { kind: 'domain', value: 'blocked.example.test' });
    const company = async (domain: string) =>
      (await admin<{ id: string }>(
        "INSERT INTO companies (id, workspace_id, first_origin, name, name_key, domain) VALUES (gen_random_uuid(), $1, 'manual', $2, $2, $2) RETURNING id",
        [a.workspaceId, domain],
      ))[0]!.id;
    for (const body of [{}, { email: 'x@sub.BLOCKED.example.test' }, { email: undefined, companyId: await company('blocked.example.test') }]) {
      const refused = await create(body);
      expect([refused.status, refused.body.error.code], JSON.stringify(body)).toEqual([409, 'blocked']);
    }
    expect(await count('contacts')).toBe(0);
    expect(await count('processing_records')).toBe(0);
  });

  it('does not tell a Member that the blocklist is why', async () => {
    await call('POST', '/suppressions', { kind: 'email', value: 'ada@example.test' });
    await call('POST', '/suppressions', { kind: 'domain', value: 'blocked.example.test' });
    for (const body of [{}, { email: 'x@blocked.example.test' }]) {
      const refused = await create(body, member);
      expect([refused.status, refused.body.error.code]).toEqual([409, 'contact_refused']);
      expect(refused.body.error.message).not.toMatch(/block|suppress|domain|address/i);
    }
    expect(await count('contacts')).toBe(0);
  });

  it('records nothing when the blocklist cannot be checked', async () => {
    await call('POST', '/suppressions', { kind: 'email', value: 'x@example.test' });
    await admin("UPDATE suppression_entries SET key_id = repeat('0', 32)");
    expect((await create()).body.error.code).toBe('blocklist_unavailable');
    expect(await count('contacts')).toBe(0);
  });

  it('belongs to one workspace, at the API and in the database', async () => {
    const contact = (await create()).body;
    const list = (await call('POST', '/lists', { name: 'List' })).body;
    for (const [method, path] of [['GET', `/contacts/${contact.id}`], ['DELETE', `/contacts/${contact.id}`], ['POST', `/contacts/${contact.id}/erasure`], ['PUT', `/lists/${list.id}/members/${contact.id}`]] as const) {
      expect((await b.owner.request(method, `${base(b)}${path}`)).status, `${method} ${path}`).toBe(404);
    }
    expect((await b.owner.request('GET', `${base()}/contacts`)).status).toBe(404);
    expect((await b.owner.request('POST', `${base(b)}/contacts`, person())).status).toBe(404);
    const theirs = await makeSource(b);
    // The same address is a separate person's record elsewhere.
    const own = await b.owner.request('POST', `${base(b)}/contacts`, person({ sourceId: theirs }));
    expect([own.status, own.body.id === contact.id]).toEqual([201, false]);
    await expect(admin('UPDATE contacts SET company_id = gen_random_uuid()')).rejects.toThrow(/foreign key/);
  });
});

describe('lists', () => {
  it('holds contacts of the workspace', async () => {
    const contact = (await create()).body;
    const list = await call('POST', '/lists', { name: 'Synthetic list' }, member);
    expect(list.status).toBe(201);
    expect((await call('PUT', `/lists/${list.body.id}/members/${contact.id}`, undefined, member)).status).toBe(204);
    expect((await call('PUT', `/lists/${list.body.id}/members/${contact.id}`)).status).toBe(204);
    expect((await call('GET', `/contacts?listId=${list.body.id}`)).body.items.map((item: { id: string }) => item.id)).toEqual([contact.id]);
    expect((await call('GET', '/lists')).body.items).toEqual([{ id: list.body.id, name: 'Synthetic list', members: 1 }]);
    expect((await call('GET', `/contacts/${contact.id}`)).body.lists).toEqual([{ id: list.body.id, name: 'Synthetic list' }]);
    expect((await call('DELETE', `/lists/${list.body.id}/members/${contact.id}`)).status).toBe(204);
    expect((await call('GET', `/contacts?listId=${list.body.id}`)).body.items).toEqual([]);
  });
});

describe('privacy requests', () => {
  it('are for Owners and Admins', async () => {
    const contact = (await create()).body;
    for (const [method, path, body] of [['PATCH', '', { firstName: 'X' }], ['GET', '/export'], ['POST', '/erasure'], ['DELETE', '']] as const) {
      expect((await call(method, `/contacts/${contact.id}${path}`, body, member)).status, `${method} ${path}`).toBe(403);
    }
    expect((await call('GET', `/contacts/${contact.id}`, undefined, member)).status).toBe(200);
  });

  it('correct a record, under the same checks as intake, without the values in the audit log', async () => {
    const contact = (await create()).body;
    await create({ email: 'other@example.test' });
    await call('POST', '/suppressions', { kind: 'email', value: 'listed@example.test' });
    const patch = (body: unknown) => call('PATCH', `/contacts/${contact.id}`, body);
    expect((await patch({ email: 'listed@example.test' })).body.error.code).toBe('blocked');
    expect((await patch({ email: 'OTHER@example.test' })).body.error.code).toBe('duplicate_contact');
    expect((await patch({ email: null, firstName: null })).status).toBe(422);
    expect((await patch({ firstOrigin: 'imported' })).status).toBe(422);
    const corrected = await patch({ email: 'ada.l@example.test', lastName: 'Lovelace', country: 'gb' });
    expect(corrected.body).toMatchObject({ email: 'ada.l@example.test', lastName: 'Lovelace', country: 'GB', firstOrigin: 'manual' });
    const audit = await admin("SELECT * FROM audit_logs WHERE target_type = 'contact'");
    expect(JSON.stringify(audit)).not.toMatch(/example\.test|Lovelace/);
  });

  it('export everything held about one person', async () => {
    const contact = (await create({ jobTitle: 'Engineer' })).body;
    const exported = await call('GET', `/contacts/${contact.id}/export`);
    expect(exported.headers.get('content-disposition')).toMatch(/attachment/);
    expect(exported.body).toMatchObject({ email: 'ada@example.test', jobTitle: 'Engineer', processing: [expect.anything()], lists: [] });
    expect(await admin("SELECT 1 FROM audit_logs WHERE action = 'contact.exported'")).toHaveLength(1);
  });

  it('erase: only the keyed hash is left of the person, and intake stays refused', async () => {
    const contact = (await create({ lastName: 'Lovelace' })).body;
    const list = (await call('POST', '/lists', { name: 'List' })).body;
    await call('PUT', `/lists/${list.id}/members/${contact.id}`);
    expect((await call('POST', `/contacts/${contact.id}/erasure`)).status).toBe(204);
    expect((await call('GET', `/contacts/${contact.id}`)).status).toBe(404);
    for (const table of ['contacts', 'list_members']) expect(await count(table), table).toBe(0);
    // A record left behind could be matched to the hash by its times, so it is not anonymous and goes too.
    expect(await count('processing_records')).toBe(0);
    expect(await count('suppression_entries')).toBe(1);
    const everything = await admin('SELECT row_to_json(c)::text AS row FROM suppression_entries c UNION ALL SELECT row_to_json(p)::text FROM processing_records p UNION ALL SELECT row_to_json(l)::text FROM audit_logs l');
    expect(JSON.stringify(everything)).not.toMatch(/ada@|Lovelace/i);
    expect((await create()).body.error.code).toBe('blocked');
  });

  it('delete removes the record without blocking the address', async () => {
    const contact = (await create()).body;
    expect((await call('DELETE', `/contacts/${contact.id}`)).status).toBe(204);
    expect(await count('suppression_entries')).toBe(0);
    expect((await create()).status).toBe(201);
  });
});

describe('retention', () => {
  it('deletes expired contacts, then their records when those expire', async () => {
    const [old, recent] = [(await create()).body, (await create({ email: 'new@example.test' })).body];
    await admin("UPDATE contacts SET collected_at = now() - interval '13 months' WHERE id = $1", [old.id]);
    await asWorker('SELECT contact_purge_expired(100)');
    expect((await admin<{ id: string }>('SELECT id FROM contacts')).map((row) => row.id)).toEqual([recent.id]);
    expect(await count('processing_records')).toBe(2);
    expect(await count('suppression_entries')).toBe(0);
    await admin("UPDATE processing_records SET contact_deleted_at = now() - interval '37 months' WHERE contact_id IS NULL");
    await asWorker('SELECT contact_purge_expired(100)');
    expect(await count('processing_records')).toBe(1);
  });

  it('follows a shorter period once confirmed, and never a longer one than approved', async () => {
    const contact = (await create()).body;
    const set = (body: unknown) => call('PUT', '/retention', body);
    expect((await set({ contactMonths: 13 })).status).toBe(422);
    expect((await set({ processingRecordMonths: 37 })).status).toBe(422);
    expect((await set({ contactMonths: 1 })).body.error.code).toBe('confirmation_required');
    expect((await set({ contactMonths: 1, confirmation: 'delete' })).body).toMatchObject({ contactMonths: 1, processingRecordMonths: 36 });
    expect(Date.parse((await call('GET', `/contacts/${contact.id}`)).body.retentionUntil)).toBeLessThan(Date.parse(contact.retentionUntil));
  });

  it('lets only Owners and Admins remove a processing record, at the database', async () => {
    await create();
    const db = new pg.Client({ connectionString: urls.app });
    await db.connect();
    try {
      const userId = (await admin<{ id: string }>("SELECT id FROM users WHERE email = 'm@example.test'"))[0]!.id;
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [a.workspaceId, userId]);
      expect((await db.query('DELETE FROM processing_records')).rowCount).toBe(0);
      await db.query('ROLLBACK');
    } finally {
      await db.end();
    }
    expect(await count('processing_records')).toBe(1);
  });

  it('leaves the worker nothing but the purge, and goes with the workspace', async () => {
    await create();
    await expect(asWorker('SELECT * FROM contacts')).rejects.toThrow(/permission denied/);
    await expect(asWorker('SELECT * FROM processing_records')).rejects.toThrow(/permission denied/);
    await admin('DELETE FROM workspaces WHERE id = $1', [a.workspaceId]);
    expect(await count('contacts')).toBe(0);
    expect(await count('processing_records')).toBe(0);
  });
});
