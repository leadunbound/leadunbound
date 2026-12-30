/** SF-18: lead preview, reason-coded feedback, the ICP change it proposes, and G13 for lead reads. Synthetic only. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let source: string;
let icp: string;
let agent: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  icp = (await call('POST', '/icps', { name: 'ICP', criteria: { titles: ['Buyer'], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } })).body.id;
  agent = (await call('POST', '/agents', { name: 'Agent', icpId: icp, sources: [{ sourceId: source }] })).body.id;
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const company = async (name: string, country: string | null) =>
  (await admin<{ id: string }>(
    "INSERT INTO companies (id, workspace_id, first_origin, name, name_key, country, country_source) VALUES (gen_random_uuid(), $1, 'manual', $2, lower($2), $3, $4) RETURNING id",
    [a.workspaceId, name, country, country && 'entered'],
  ))[0]!.id;
const person = async (name: string, more: Record<string, unknown> = {}) =>
  (await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', firstName: name, email: `${name.toLowerCase()}@example.test`, ...more })).body.id as string;
const preview = (client: Client = a.owner) => call('POST', `/agents/${agent}/previews`, undefined, client);
const names = (body: { results: Array<{ contact: { firstName: string } }> }) => body.results.map((result) => result.contact.firstName);
const feedback = (leadId: string, body: unknown, client: Client = a.owner) => call('POST', `/leads/${leadId}/feedback`, body, client);
const icpNow = async () => (await call('GET', '/icps')).body.items[0];

describe('a preview', () => {
  it('shows at most five leads with their evidence and no score, matches first', async () => {
    const de = await company('German', 'DE');
    const fr = await company('French', 'FR');
    for (const name of ['U1', 'U2', 'U3', 'U4', 'U5']) await person(name);
    await person('Match', { jobTitle: 'Buyer', companyId: de });
    await person('Miss', { jobTitle: 'Buyer', companyId: fr });
    const made = await preview(member);
    expect(made.status).toBe(201);
    expect(made.body.results).toHaveLength(5);
    expect(names(made.body)[0]).toBe('Match');
    expect(names(made.body)).not.toContain('Miss');
    expect(made.body.results[0]).toMatchObject({
      contact: { firstName: 'Match', jobTitle: 'Buyer', verification: 'unverified' },
      company: { name: 'German', country: 'DE' },
      icp: { outcome: 'match', reasons: expect.any(Array) },
      evidence: { processing: [expect.objectContaining({ origin: 'manual', basis: 'legitimate_interests', sourceId: source })], signals: [] },
      eligibility: 'unknown',
      feedback: null,
    });
    expect(made.body.results[1].icp.outcome).toBe('unknown');
    // P04: the score is shown with its parts, apart from identity, verification and eligibility.
    expect(made.body.results[0].score).toMatchObject({ band: 'low', unknown: ['intent', 'recency'] });
    expect(made.body.results[0].score.components.map((one: { name: string }) => one.name)).toEqual(['fit', 'intent', 'recency', 'data_quality']);
    expect((await call('GET', `/agents/${agent}/previews/${made.body.id}`, undefined, member)).body.results).toEqual(made.body.results);
    // Nothing is sent, queued or created by previewing.
    expect(Number((await admin<{ n: string }>('SELECT count(*) AS n FROM jobs'))[0]!.n)).toBe(0);
  });

  it('takes leads only from the agent’s sources, and attaches signals with the recorded identity', async () => {
    const other = (await call('POST', '/sources', { name: 'Other', kind: 'manual' })).body.id as string;
    const site = await company('German', 'DE');
    await person('Elsewhere', { sourceId: other });
    await person('Evidenced', { sourceId: other, companyId: site });
    const signal = (await call('POST', '/signals', { sourceId: source, title: 'Synthetic tender', url: 'https://news.example.test/1', type: 'public_tender' })).body.id;
    await call('POST', `/signals/${signal}/convert`, { companyId: site });
    const made = (await preview()).body;
    expect(names(made)).toEqual(['Evidenced']);
    expect(made.results[0].evidence.signals).toEqual([expect.objectContaining({ id: signal, title: 'Synthetic tender', url: 'https://news.example.test/1', identity: 'confirmed' })]);
  });

  it('leaves out blocked, erased and expired contacts, also after it was made', async () => {
    const [blocked, erased, expired] = [await person('Blocked'), await person('Erased'), await person('Expired')];
    await person('Stays');
    const made = (await preview()).body;
    expect(made.results).toHaveLength(4);
    await call('POST', '/suppressions', { kind: 'email', value: 'blocked@example.test' });
    await call('POST', `/contacts/${erased}/erasure`);
    await admin("UPDATE contacts SET collected_at = now() - interval '13 months' WHERE id = $1", [expired]);
    expect(names((await call('GET', `/agents/${agent}/previews/${made.id}`)).body)).toEqual(['Stays']);
    expect(names((await preview()).body)).toEqual(['Stays']);
    expect((await feedback(blocked, { previewId: made.id, verdict: 'accept' })).status).toBe(404);
  });

  it('needs an ICP and a working blocklist', async () => {
    await person('One');
    await call('POST', '/suppressions', { kind: 'email', value: 'x@example.test' });
    await admin("UPDATE suppression_entries SET key_id = repeat('0', 32)");
    expect((await preview()).body.error.code).toBe('blocklist_unavailable');
    await call('PATCH', `/agents/${agent}`, { icpId: null });
    expect((await preview()).body.error.code).toBe('no_icp');
  });
});

describe('feedback', () => {
  it('records the reason, keeps identity confidence apart, and proposes a change that applies only on accept', async () => {
    const lead = await person('Wrong', { jobTitle: 'Intern', companyId: await company('Austrian', 'AT') });
    const second = await person('Other', { jobTitle: 'Clerk' });
    // No stated criteria, so that both leads are shown.
    await admin("UPDATE icp_versions SET criteria = jsonb_set(jsonb_set(criteria, '{countries}', '[]'), '{titles}', '[]')");
    const made = (await preview()).body;
    expect(made.proposal).toBe(null);
    expect((await feedback(lead, { previewId: made.id, verdict: 'reject' })).status).toBe(422);
    expect((await feedback(lead, { previewId: made.id, verdict: 'accept', reason: 'role' })).status).toBe(422);
    expect((await feedback(lead, { previewId: made.id, verdict: 'reject', reason: 'role', identity: 'unconfirmed' }, member)).status).toBe(200);
    expect((await feedback(second, { previewId: made.id, verdict: 'reject', reason: 'industry' })).status).toBe(200);
    let read = (await call('GET', `/agents/${agent}/previews/${made.id}`)).body;
    expect(read.results.find((result: { leadId: string }) => result.leadId === lead).feedback).toEqual({ verdict: 'reject', reason: 'role', identity: 'unconfirmed' });
    expect(read.proposal).toEqual({ baseVersion: 1, exclusions: { titles: ['Intern'], countries: [] }, nothingRecorded: ['industry'] });
    expect((await icpNow()).version).toBe(1);

    // Saying it again replaces it.
    await feedback(lead, { previewId: made.id, verdict: 'reject', reason: 'location' });
    read = (await call('GET', `/agents/${agent}/previews/${made.id}`)).body;
    expect(read.proposal.exclusions).toEqual({ titles: [], countries: ['AT'] });
    const accept = (body: unknown) => call('POST', `/agents/${agent}/previews/${made.id}/accept`, body, member);
    expect((await accept({ baseVersion: 1, exclusions: { countries: ['CH'] } })).body.error.code).toBe('not_proposed');
    expect((await accept({ baseVersion: 2 })).body.error.code).toBe('version_conflict');
    const accepted = await accept({ baseVersion: 1 });
    expect([accepted.status, accepted.body.version, accepted.body.criteria.exclusions.countries]).toEqual([200, 2, ['AT']]);
    // Re-run: the excluded lead is gone.
    expect(names((await preview()).body)).toEqual(['Other']);
  });

  it('is only for a lead the preview showed, in this workspace', async () => {
    const lead = await person('One');
    const made = (await preview()).body;
    const unshown = await person('Two');
    expect((await feedback(unshown, { previewId: made.id, verdict: 'accept' })).status).toBe(404);
    expect((await b.owner.request('POST', `${base(b)}/leads/${lead}/feedback`, { previewId: made.id, verdict: 'accept' })).status).toBe(404);
    expect((await b.owner.request('GET', `${base(b)}/agents/${agent}/previews/${made.id}`)).status).toBe(404);
    expect((await b.owner.request('GET', `${base()}/agents/${agent}/previews/${made.id}`)).status).toBe(404);
    expect((await b.owner.request('POST', `${base(b)}/agents/${agent}/previews`)).status).toBe(404);
    const db = new pg.Client({ connectionString: urls.app });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.workspace_id', $1, true)", [b.workspaceId]);
      expect((await db.query('SELECT 1 FROM preview_runs UNION ALL SELECT 1 FROM lead_feedback')).rowCount).toBe(0);
      await db.query('ROLLBACK');
    } finally {
      await db.end();
    }
  });
});

describe('lead reads and membership changes (G13, R-05)', () => {
  it('make every read of lead data wait for a removal and then refuse it', async () => {
    const lead = await person('One');
    const made = (await preview()).body;
    const removed = await addMember(app, a.owner, a.workspaceId, 'reader@example.test', 'admin');
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await holder.query('DELETE FROM memberships WHERE user_id = $1', [removed.userId]);
      let settled = 0;
      const requests = [
        ['GET', '/contacts'], ['GET', `/contacts/${lead}`], ['GET', `/contacts/${lead}/export`], ['GET', '/contacts/export'], ['GET', '/lists'],
        ['GET', '/suppressions'], ['GET', `/agents/${agent}/previews/${made.id}`], ['POST', `/agents/${agent}/previews`],
      ].map(([method, path]) => call(method!, path!, undefined, removed.client).finally(() => (settled += 1)));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(0);
      await holder.query('COMMIT');
      for (const response of await Promise.all(requests)) expect(response.status).toBe(404);
    } finally {
      await holder.end();
    }
  });
});
