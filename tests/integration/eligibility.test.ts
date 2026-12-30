/** P04: eligibility policies, permissions with their evidence, and the deterministic decision. Synthetic only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let source: string;
let contact: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  contact = await person('buyer@example.test', 'DE');
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const person = async (email: string, country: string | null) =>
  (await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email, country })).body.id as string;
const POLICY = { jurisdiction: 'DE', channel: 'email', permittedBases: ['consent', 'legitimate_interests'], consentEvidenceRequired: false };
const REVIEW = { legalReviewer: 'Synthetic Reviewer', reviewedOn: '2026-12-01' };
const addPolicy = async (over: Record<string, unknown> = {}) => call('POST', '/eligibility-policies', { ...POLICY, ...REVIEW, ...over });
const permit = (id = contact, over: Record<string, unknown> = {}, client?: Client) =>
  call('POST', `/contacts/${id}/permissions`, { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['assessment 7'], ...over }, client);
const decision = async (id = contact) => (await call('GET', `/contacts/${id}/eligibility`)).body;

describe('eligibility', () => {
  it('is unknown until a reviewed policy and a permission exist', async () => {
    expect(await decision()).toEqual({ result: 'unknown', reasons: ['no_policy'], jurisdiction: 'DE', policyVersion: null });
    expect((await addPolicy({ legalReviewer: undefined, reviewedOn: undefined })).status).toBe(201);
    expect((await decision()).reasons).toEqual(['policy_not_reviewed']);
    expect((await addPolicy()).body.version).toBe(2);
    expect(await decision()).toMatchObject({ result: 'unknown', reasons: ['no_permission'], policyVersion: 2 });
    const given = await permit();
    expect(given.status).toBe(201);
    expect(given.body).toMatchObject({ basis: 'legitimate_interests', policyVersion: 2, decidedBy: a.userId, withdrawnAt: null });
    expect((await decision()).result).toBe('eligible');
    // A new policy version leaves the permission behind.
    await addPolicy();
    expect((await decision()).reasons).toEqual(['permission_under_another_policy']);
  });

  it('refuses a permission with no policy to record it under, or a basis the policy does not permit', async () => {
    expect((await permit()).body.error.code).toBe('no_policy');
    await addPolicy();
    expect((await permit(contact, { basis: 'contract' })).body.error.code).toBe('basis_not_permitted');
    expect((await permit(await person('nowhere@example.test', null))).body.error.code).toBe('no_policy');
  });

  it('needs evidence of consent, and keeps a withdrawal', async () => {
    await addPolicy();
    expect((await permit(contact, { basis: 'consent' })).status).toBe(422);
    const given = await permit(contact, { basis: 'consent', consent: { agreed: 'Product news by email', textVersion: 'v1', agreedAt: '2026-12-02', method: 'Signup form', proofReference: 'form-1' } });
    expect(given.status).toBe(201);
    expect((await decision()).result).toBe('eligible');
    expect((await call('GET', `/contacts/${contact}/permissions`)).body.items[0].consent).toMatchObject({ textVersion: 'v1', proofReference: 'form-1' });
    // An access request returns them with everything else held about the person.
    const held = (await call('GET', `/contacts/${contact}/export`)).body;
    expect(held.permissions).toHaveLength(1);
    expect(held.consent[0]).toMatchObject({ textVersion: 'v1' });
    expect((await call('POST', `/contacts/${contact}/permissions/${given.body.id}/withdraw`)).status).toBe(200);
    expect(await decision()).toMatchObject({ result: 'ineligible', reasons: ['permission_withdrawn'] });
  });

  it('expires, and is voided by a changed address', async () => {
    await addPolicy();
    expect((await permit(contact, { expiresOn: '2020-01-01' })).status).toBe(422);
    await permit();
    await admin("UPDATE contact_permissions SET expires_at = now() - interval '1 day'");
    expect((await decision()).reasons).toEqual(['permission_expired']);
    await permit();
    expect((await decision()).result).toBe('eligible');
    expect((await call('PATCH', `/contacts/${contact}`, { email: 'other@example.test' })).status).toBe(200);
    expect((await decision()).reasons).toEqual(['address_changed']);
  });

  it('lets the blocklist override a permission, also in the CSV export', async () => {
    await addPolicy();
    await permit();
    const exported = async () => (await fetch(new URL(`${base()}/contacts/export`, app.url), { headers: { cookie: a.owner.cookie } })).text();
    expect(await exported()).toContain('eligible');
    await call('POST', '/suppressions', { kind: 'email', value: 'buyer@example.test' });
    expect(await decision()).toMatchObject({ result: 'suppressed', reasons: ['on_blocklist'] });
    expect(await exported()).toContain('suppressed');
  });

  it('is shown in the contact list to Owners and Admins only', async () => {
    await addPolicy();
    await permit();
    expect((await call('GET', '/contacts')).body.items[0].eligibility).toBe('eligible');
    expect((await call('GET', '/contacts', undefined, member)).body.items[0]).not.toHaveProperty('eligibility');
    // A list that cannot be checked against the blocklist still loads, and nothing in it is eligible.
    const closed = await startApp(false, [], undefined, undefined, false, null);
    try {
      const owner = new (a.owner.constructor as typeof import('./helpers.js').Client)(closed.url);
      await owner.signIn(a.email);
      const listed = (await owner.request('GET', `${base()}/contacts`)).body.items[0];
      expect(listed).toMatchObject({ eligibility: 'unknown', score: null });
      // The contact still opens, without a score: who may be a lead cannot be checked.
      expect((await owner.request('GET', `${base()}/contacts/${listed.id}`)).body).toMatchObject({ id: listed.id, score: null });
    } finally {
      await closed.close();
    }
  });

  it('is for Owners and Admins only, inside their own workspace', async () => {
    await addPolicy();
    const given = await permit();
    for (const [method, path, body] of [
      ['GET', '/eligibility-policies'],
      ['POST', '/eligibility-policies', POLICY],
      ['GET', `/contacts/${contact}/permissions`],
      ['POST', `/contacts/${contact}/permissions`, { channel: 'email', basis: 'consent' }],
      ['POST', `/contacts/${contact}/permissions/${given.body.id}/withdraw`],
      ['GET', `/contacts/${contact}/eligibility`],
    ] as const) {
      expect((await call(method, path, body, member)).status, `${method} ${path}`).toBe(403);
      expect((await b.owner.request(method, `${base()}${path}`, body)).status, `${method} ${path}`).toBe(404);
      const own = path.startsWith('/contacts') ? (await b.owner.request(method, `${base(b)}${path}`, body)).status : 404;
      expect([404, 422], `${method} ${path}`).toContain(own);
    }
    expect((await b.owner.request('GET', `${base(b)}/eligibility-policies`)).body.items).toEqual([]);
    const seen = await admin('SELECT action FROM audit_logs WHERE action LIKE $1', ['%permission%']);
    expect(seen).toHaveLength(1);
  });

  it('keeps permission records without the person after deletion, and removes them on erasure', async () => {
    await addPolicy();
    await permit(contact, { basis: 'consent', consent: { agreed: 'News', textVersion: 'v1', agreedAt: '2026-12-02', method: 'Form', proofReference: 'f-1' } });
    await call('DELETE', `/contacts/${contact}`);
    const rows = () => admin('SELECT contact_id, contact_deleted_at FROM contact_permissions UNION ALL SELECT contact_id, contact_deleted_at FROM consent_evidence');
    expect(await rows()).toHaveLength(2);
    expect((await rows()).every((row) => row.contact_id === null && row.contact_deleted_at !== null)).toBe(true);
    await admin("UPDATE contact_permissions SET contact_deleted_at = now() - interval '37 months'");
    await admin("UPDATE consent_evidence SET contact_deleted_at = now() - interval '37 months'");
    await admin('SELECT contact_purge_expired(100)');
    expect(await rows()).toHaveLength(0);

    const other = await person('gone@example.test', 'DE');
    await permit(other);
    expect((await call('POST', `/contacts/${other}/erasure`)).status).toBe(204);
    expect(await rows()).toHaveLength(0);
  });
});
