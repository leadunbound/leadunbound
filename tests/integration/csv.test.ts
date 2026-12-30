/** SF-14: CSV dry run, confirm and export. Synthetic records and hostile files only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  source = (await call('POST', '/sources', { name: 'CSV', kind: 'manual' })).body.id;
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const mapping = { email: 'Email', firstName: 'First', companyDomain: 'Domain', company: 'Company', country: 'Country' };
const HEADER = 'Email,First,Company,Domain,Country';
const file = (rows: string[], header = HEADER) => Buffer.from([header, ...rows].join('\r\n')).toString('base64');
const request = (rows: string[], more: Record<string, unknown> = {}) => ({ content: file(rows), mapping, sourceId: source, basis: 'legitimate_interests', ...more });
const dry = (rows: string[], more?: Record<string, unknown>, client?: Client) => call('POST', '/contacts/import', request(rows, more), client);
const confirm = (rows: string[], digest: string, more: Record<string, unknown> = {}) => dry(rows, { ...more, confirm: digest });
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);
const stored = () => Promise.all(['contacts', 'processing_records', 'companies', 'company_sources', 'audit_logs'].map(count));
const outcomes = (body: { rows: Array<{ outcome: string }> }) => body.rows.map((row) => row.outcome);
/** The exported file, as text. */
async function exported(client: Client = a.owner, tenant: Tenant = a) {
  const response = await fetch(new URL(`${base(tenant)}/contacts/export`, app.url), { headers: { cookie: client.cookie } });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

describe('import', () => {
  const rows = [
    'ada@example.test,Ada,Analytical,analytical.example.test,GB',
    'grace@example.test,Grace,Analytical,analytical.example.test,',
    'listed@example.test,Listed,,,',
    'x@blocked.example.test,Domain,,,',
    'y@example.test,Site,Site,blocked.example.test,',
    'not-an-address,Broken,,,',
    'ADA@example.test,Again,,,',
    `long@example.test,${'x'.repeat(101)},,,`,
  ];
  beforeEach(async () => {
    await call('POST', '/suppressions', { kind: 'email', value: 'listed@example.test' });
    await call('POST', '/suppressions', { kind: 'domain', value: 'blocked.example.test' });
  });

  it('dry run reports every row and writes nothing', async () => {
    const before = await stored();
    const report = await dry(rows);
    expect(report.status).toBe(200);
    expect(outcomes(report.body)).toEqual(['create', 'create', 'blocked', 'blocked', 'blocked', 'rejected', 'rejected', 'rejected']);
    expect(report.body.rows.slice(0, 2).map((row: { company: string }) => row.company)).toEqual(['new', 'new']);
    expect(report.body.summary).toEqual({ total: 8, create: 2, existing: 0, blocked: 3, rejected: 3 });
    expect(report.body.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await stored()).toEqual(before);
  });

  it('confirm stores what was shown, as imported, and a rerun adds nothing', async () => {
    const report = (await dry(rows)).body;
    const done = await confirm(rows, report.digest);
    expect([done.status, done.body.summary.create]).toEqual([200, 2]);
    expect((await admin('SELECT email, first_origin, verification FROM contacts ORDER BY email'))).toEqual([
      { email: 'ada@example.test', first_origin: 'imported', verification: 'unverified' },
      { email: 'grace@example.test', first_origin: 'imported', verification: 'unverified' },
    ]);
    expect(await admin('SELECT DISTINCT origin, basis, source_id FROM processing_records')).toEqual([
      { origin: 'imported', basis: 'legitimate_interests', source_id: source },
    ]);
    // A country that came with a file is a person's entry, never a source's statement (CR-002 N11).
    expect(await admin('SELECT DISTINCT country, country_source FROM contacts WHERE country IS NOT NULL')).toEqual([expect.objectContaining({ country_source: 'entered' })]);
    expect(await admin('SELECT name, domain, first_origin FROM companies')).toEqual([{ name: 'Analytical', domain: 'analytical.example.test', first_origin: 'imported' }]);
    expect(await count('contacts WHERE company_id IS NOT NULL')).toBe(2);

    const after = await stored();
    expect((await confirm(rows, report.digest)).body.error.code).toBe('dry_run_changed');
    const again = (await dry(rows)).body;
    expect(again.summary).toMatchObject({ create: 0, existing: 2 });
    expect((await confirm(rows, again.digest)).status).toBe(200);
    expect((await stored()).slice(0, 4)).toEqual(after.slice(0, 4));
  });

  it('stores nothing when what would be stored is no longer what was shown', async () => {
    const report = (await dry(rows)).body;
    expect((await confirm(rows, report.digest, { basis: 'consent' })).body.error.code).toBe('dry_run_changed');
    expect((await confirm([...rows, 'z@example.test,Zed,,,'], report.digest)).body.error.code).toBe('dry_run_changed');
    await call('POST', '/suppressions', { kind: 'email', value: 'grace@example.test' });
    expect((await confirm(rows, report.digest)).body.error.code).toBe('dry_run_changed');
    expect(await count('contacts')).toBe(0);
  });

  it('does not attach a company on a weak or missing match', async () => {
    await call('POST', '/contacts', { sourceId: source, basis: 'consent', email: 'seed@example.test' });
    await admin("INSERT INTO companies (id, workspace_id, first_origin, name, name_key, domain) VALUES (gen_random_uuid(), $1, 'manual', 'Known', 'known', 'known.example.test')", [a.workspaceId]);
    const lines = ['a@example.test,A,known,,', 'b@example.test,B,Other,known.example.test,', 'c@example.test,C,,unknown.example.test,', 'd@example.test,D,Known,other.example.test,'];
    const report = (await dry(lines)).body;
    expect(report.rows.map((row: { company: string }) => row.company)).toEqual(['not_linked', 'link', 'not_linked', 'not_linked']);
    await confirm(lines, report.digest);
    expect(await count('companies')).toBe(1);
    expect(await count('contacts WHERE company_id IS NOT NULL')).toBe(1);
  });

  it('refuses files and requests it cannot take, without echoing them', async () => {
    const bad = async (body: Record<string, unknown>) => call('POST', '/contacts/import', { ...request(rows), ...body });
    expect((await bad({ content: Buffer.from('Email\r\n"secret@example.test').toString('base64'), mapping: { email: 'Email' } })).body.error.code).toBe('csv_malformed');
    expect((await bad({ content: Buffer.alloc(5 * 1024 * 1024 + 1, 'a').toString('base64') })).body.error.code).toBe('csv_too_large');
    expect((await bad({ mapping: { email: 'Nope' } })).body.error.code).toBe('csv_bad_mapping');
    for (const body of [{ content: 'not base64 !' }, { basis: undefined }, { sourceId: undefined }, { mapping: {} }, { extra: 1 }]) {
      const refused = await bad(body);
      expect([422, 409], JSON.stringify(body)).toContain(refused.status);
      expect(JSON.stringify(refused.body)).not.toContain('example.test');
    }
    const huge = await bad({ content: 'A'.repeat(8 * 1024 * 1024) });
    expect([huge.status, huge.body.error.code]).toEqual([413, 'request_error']);
    expect(await count('contacts')).toBe(0);
  });

  it('takes a file of exactly 5 MiB, and no other route takes a large body', async () => {
    const head = 'Email,Note\n';
    let content = head;
    for (let index = 0; content.length < 5 * 1024 * 1024; index++) {
      const start = `p${index}@example.test,`;
      const room = 5 * 1024 * 1024 - content.length - start.length - 1;
      content += `${start}${'x'.repeat(Math.min(1_900, Math.max(1, room)))}\n`;
    }
    content = content.slice(0, 5 * 1024 * 1024);
    const whole = await call('POST', '/contacts/import', { ...request([]), content: Buffer.from(content).toString('base64'), mapping: { email: 'Email' } });
    expect([whole.status, whole.body.error?.code]).toEqual([200, undefined]);
    const elsewhere = await call('POST', '/contacts', { firstName: 'x'.repeat(100_000) });
    expect(elsewhere.status).toBe(413);
  }, 60_000);

  it('takes a file at the row limit', async () => {
    const many = Array.from({ length: 10_000 }, (_value, index) => `p${index}@example.test,P,Company ${index % 500},c${index % 500}.example.test,DE`);
    const report = (await dry(many)).body;
    expect(report.summary).toMatchObject({ total: 10_000, create: 10_000 });
    expect((await confirm(many, report.digest)).status).toBe(200);
    expect([await count('contacts'), await count('companies')]).toEqual([10_000, 500]);
    expect((await exported()).text.trim().split('\r\n')).toHaveLength(10_001);
  }, 120_000);
});

describe('who and where', () => {
  it('is for Owners and Admins, in their own workspace', async () => {
    expect((await dry(['a@example.test,A,,,'], {}, member)).status).toBe(403);
    expect((await exported(member)).status).toBe(403);
    expect((await b.owner.request('POST', `${base()}/contacts/import`, request(['a@example.test,A,,,']))).status).toBe(404);
    expect((await b.owner.request('POST', `${base(b)}/contacts/import`, request(['a@example.test,A,,,']))).status).toBe(404);
    expect((await exported(b.owner, a)).status).toBe(404);
    expect((await fetch(new URL(`${base()}/contacts/import`, app.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect((await dry(['a@example.test,A,,,'], { sourceId: (await call('POST', '/sources', { name: 'T', kind: 'ted' })).body.id })).status).toBe(422);
  });
});

describe('export', () => {
  const column = (text: string) => text.trim().split('\r\n').slice(1).map((line) => [line.split(',')[0], line.split(',').at(-4)]);

  it('marks a blocked contact suppressed, and no contact eligible', async () => {
    const lines = ['a@example.test,A,,,', 'b@example.test,B,,,', 'c@example.test,C,Site,site.example.test,'];
    await confirm(lines, (await dry(lines)).body.digest);
    // Blocked after they were stored, by address and by company domain.
    await call('POST', '/suppressions', { kind: 'email', value: 'a@example.test' });
    await call('POST', '/suppressions', { kind: 'domain', value: 'site.example.test' });
    expect(column((await exported()).text).sort()).toEqual([
      ['"a@example.test"', '"suppressed"'],
      ['"b@example.test"', '"unknown"'],
      ['"c@example.test"', '"suppressed"'],
    ]);
  });

  it('is refused when the blocklist cannot be checked', async () => {
    await call('POST', '/suppressions', { kind: 'email', value: 'x@example.test' });
    await admin("UPDATE suppression_entries SET key_id = repeat('0', 32)");
    expect((await exported()).status).toBe(409);
  });

  it('neutralizes formulas, holds only this workspace and is recorded', async () => {
    const lines = ['a@example.test,"=HYPERLINK(""http://x.example.test"")",@cmd,cmd.example.test,DE'];
    await confirm(lines, (await dry(lines)).body.digest);
    const out = await exported();
    expect(out.status).toBe(200);
    expect(out.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(out.headers.get('content-disposition')).toMatch(/attachment/);
    expect(out.headers.get('cache-control')).toBe('no-store');
    expect(out.text).toContain('"\'=HYPERLINK(""http://x.example.test"")"');
    expect(out.text).toContain('"\'@cmd"');
    expect(out.text.split('\r\n')[0]).toBe('"email","firstName","lastName","jobTitle","company","companyDomain","country","language","verification","firstOrigin","collectedAt","retentionUntil","eligibility","score","scoreBand","review"');
    expect((await exported(b.owner, b)).text.trim().split('\r\n')).toHaveLength(1);
    expect(await admin("SELECT 1 FROM audit_logs WHERE action = 'contacts.exported' AND workspace_id = $1", [a.workspaceId])).toHaveLength(1);
  });
});
