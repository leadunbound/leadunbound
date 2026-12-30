/** P04: the lead review queue, approve and reject with actor and time. Synthetic only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: { client: Client; userId: string };
let source: string;
let first: string;
let second: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
  source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  first = await person('first@example.test');
  second = await person('second@example.test');
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const person = async (email: string) => (await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email })).body.id as string;
const queue = async (query = '') => (await call('GET', `/review${query}`, undefined, member.client)).body;
const waiting = async () => (await queue()).items.map((item: { leadId: string }) => item.leadId);
const decide = (id: string, body: unknown, client: Client = member.client) => call('POST', `/leads/${id}/review`, body, client);

describe('lead review', () => {
  it('queues undecided contacts with their evidence, and records who decided and when', async () => {
    expect(await waiting()).toEqual([first, second]);
    expect((await queue()).items[0]).toMatchObject({ contact: { email: 'first@example.test', verification: 'unverified' }, evidence: { processing: [{ basis: 'legitimate_interests' }], signals: [] }, review: null });
    const approved = await decide(first, { decision: 'approve' });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ state: 'approved', reason: null, decidedBy: member.userId });
    expect(Date.parse(approved.body.decidedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await decide(second, { decision: 'reject', reason: 'role' })).body).toMatchObject({ state: 'rejected', reason: 'role' });
    expect(await waiting()).toEqual([]);
    expect((await call('GET', `/contacts/${second}`)).body.review).toMatchObject({ state: 'rejected', reason: 'role', decidedBy: member.userId });
  });

  it('needs a reason to reject and none to approve, keeps one decision and audits each', async () => {
    expect((await decide(first, { decision: 'reject' })).status).toBe(422);
    expect((await decide(first, { decision: 'approve', reason: 'role' })).status).toBe(422);
    await decide(first, { decision: 'approve' });
    await decide(first, { decision: 'approve' });
    expect((await decide(first, { decision: 'reject', reason: 'other' })).body.state).toBe('rejected');
    expect(await admin('SELECT state FROM lead_reviews')).toEqual([{ state: 'rejected' }]);
    expect(await admin("SELECT action FROM audit_logs WHERE action LIKE 'lead.%' ORDER BY created_at")).toEqual([{ action: 'lead.approved' }, { action: 'lead.rejected' }]);
  });

  it('grants no eligibility by approval, and neither shows nor accepts a blocked contact', async () => {
    await decide(first, { decision: 'approve' });
    expect((await call('GET', `/contacts/${first}/eligibility`)).body.result).toBe('unknown');
    await call('POST', '/suppressions', { kind: 'email', value: 'second@example.test' });
    expect(await waiting()).toEqual([]);
    expect((await decide(second, { decision: 'approve' })).status).toBe(404);
  });

  it('ranks by score, then the longest waiting, and keeps its place when the last one read is decided', async () => {
    const better = (await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email: 'better@example.test', jobTitle: 'Buyer' })).body.id as string;
    expect(await waiting()).toEqual([better, first, second]);
    const page = await queue('?limit=1');
    expect(page.items.map((item: { leadId: string }) => item.leadId)).toEqual([better]);
    await decide(better, { decision: 'approve' });
    const next = await queue(`?limit=1&cursor=${page.nextCursor}`);
    expect(next.items.map((item: { leadId: string }) => item.leadId)).toEqual([first]);
    expect((await call('GET', '/review?cursor=nonsense', undefined, member.client)).status).toBe(422);
  });

  it('pages the queue', async () => {
    const page = await queue('?limit=1');
    expect(page.items.map((item: { leadId: string }) => item.leadId)).toEqual([first]);
    expect((await queue(`?limit=1&cursor=${page.nextCursor}`)).items.map((item: { leadId: string }) => item.leadId)).toEqual([second]);
  });

  it('stays inside the workspace and ends with the contact', async () => {
    expect((await b.owner.request('GET', `${base()}/review`)).status).toBe(404);
    expect((await b.owner.request('GET', `${base(b)}/review`)).body.items).toEqual([]);
    expect((await b.owner.request('POST', `${base(b)}/leads/${first}/review`, { decision: 'approve' })).status).toBe(404);
    await decide(first, { decision: 'approve' });
    await call('DELETE', `/contacts/${first}`);
    expect(await admin('SELECT * FROM lead_reviews')).toEqual([]);
  });
});
