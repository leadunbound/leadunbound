/** DEMO synthetic P05 integration with a local mailbox only. */
import { ledger, reconcile } from '@osp/database/restore';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { addMember, admin, createTenantB, openWindow, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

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
  await openWindow(a.workspaceId);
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
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
afterEach(async () => { await worker?.close(); worker = undefined; });
const post = (path: string, data: unknown = {}, client?: Client) => call('POST', path, data, client);
const policy = () => post('/eligibility-policies', { ...POLICY, ...REVIEW });
const allow = async (id = contact) => {
  expect((await post('/leads/' + id + '/review', { decision: 'approve' })).status).toBe(200);
  const r = await post('/contacts/' + id + '/permissions', { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO'] });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const mailbox = (fixture = 'pass') => post('/mailbox', { connected: true, fixture, dailyLimit: 3 });
const copy = { subject: 'DEMO', body: 'Would a demo help?' };
const prepare = async (delays = [0]) => {
  const agentId = (await post('/agents', { name: 'DEMO' })).body.id;
  const plan = { agentId, goal: 'Demo', tone: 'Formal', language: 'en', delays, budget: 3 };
  const c = await post('/campaigns', plan);
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  expect(c.body.state).toBe('draft');
  return { path: '/campaigns/' + c.body.id, plan };
};
const draft = async (path: string, step = 1, contactId = contact) => {
  const d = await post(path + '/drafts', { contactId, step, ...copy }, member);
  expect(d.status, JSON.stringify(d.body)).toBe(201);
  return '/drafts/' + d.body.id;
};
const approve = async (path: string, step = 1, id = contact) => {
  const d = await draft(path, step, id);
  const r = await post(d + '/approve');
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return d;
};
const start = async (outcome: 'accepted' | 'timeout' | 'timeout_found' | 'timeout_absent' = 'accepted') => {
  const mail: { body: string; headers: Record<string, string>; idempotencyKey: string }[] = [];
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, demoMailbox: m => { mail.push(m); return outcome; } });
  return mail;
};
const ready = async (delays = [0]) => {
  const { path } = await prepare(delays);
  await mailbox(); await policy();
  const permission = await allow();
  for (let i = 1; i <= delays.length; i++) await approve(path, i);
  expect((await post(path + '/activate')).status).toBe(201);
  return { path, permission };
};
const state = async () => (await admin('SELECT state FROM enrollments ORDER BY due_at'))[0]?.state;

it('requires explicit language, spacing, exact approval, lead review and permission', async () => {
  const { path, plan } = await prepare();
  expect((await post('/campaigns', plan)).status).toBe(409);
  for (const language of ['', 'fr']) expect((await call('PATCH', path, { ...plan, language })).status).toBe(422);
  expect((await call('PATCH', path, { ...plan, delays: [0, 23] })).status).toBe(422);
  expect((await post(path + '/activate')).status).toBe(409);
  expect((await post(path + '/drafts', { contactId: contact, step: 1, ...copy, body: 'As we discussed' })).status).toBe(409);
  expect((await post(path + '/drafts', { contactId: contact, step: 1, generate: crypto.randomUUID() })).status).toBe(409);
  const other = await person('not-allowed@example.test', 'DE');
  expect((await post(path + '/drafts', { contactId: other, step: 1, ...copy })).status).toBe(409);
  const d = await draft(path);
  expect((await post(d + '/approve')).status).toBe(409);
  expect((await post(d + '/approve', {}, member)).status).toBe(403);
  expect((await post(path + '/activate', {}, member)).status).toBe(403);
  expect((await b.owner.request('GET', base(b) + path)).status).toBe(404);
  await policy(); await allow(); await mailbox();
  expect((await post(d + '/approve')).status).toBe(201);
  const edited = await draft(path);
  expect((await post(d + '/reject')).status).toBe(409);
  expect((await post(path + '/activate')).status).toBe(409);
  expect((await post(edited + '/reject')).status).toBe(201);
  expect((await post(path + '/activate')).status).toBe(409);
  expect((await admin('SELECT decision FROM message_drafts ORDER BY version')).map(x => x.decision)).toEqual(['approved', 'rejected']);
});
it('runs a full sequence once with a 24h floor, then accepts only a scoped one-click POST', async () => {
  const { path } = await ready([0, 24]);
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('scheduled');
  await expect.poll(() => sent.length, { timeout: 8000 }).toBe(1);
  await expect.poll(async () => (await admin('SELECT step FROM enrollments'))[0]?.step).toBe(2);
  expect((await admin("SELECT due_at > now()+interval '23 hours' AS spaced FROM enrollments"))[0]?.spaced).toBe(true);
  await admin("UPDATE outreach_attempts SET attempted_at=now()-interval '25 hours'; UPDATE enrollments SET due_at=now()");
  await expect.poll(state, { timeout: 8000 }).toBe('completed');
  expect(sent).toHaveLength(2);
  expect((await call('GET', path)).body.items[0].state).toBe('completed');
  const msg = sent[0]!;
  expect(msg.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  const link = msg.headers['List-Unsubscribe']!.slice(1, -1);
  expect(msg.body).toContain('DEMO · Demo Sender · Demo Works · 1 Test Street, Example · Unsubscribe: ' + link);
  const url = app.url + new URL(link).pathname;
  expect((await fetch(url)).status).toBe(200);
  const opt = (body: string) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  expect((await opt('wrong')).status).toBe(400);
  expect(await admin('SELECT id FROM suppression_entries')).toHaveLength(0);
  for (let i = 0; i < 2; i++) expect((await opt('List-Unsubscribe=One-Click')).status).toBe(200);
  expect(await admin('SELECT workspace_id FROM suppression_entries')).toEqual([{ workspace_id: a.workspaceId }]);
  for (const bad of [url + 'x', url.replace(/[^/]+$/, 'a'.repeat(43))]) {
    const refused = await fetch(bad);
    expect(refused.status).toBe(404);
    expect(await refused.text()).toContain('Invalid link');
  }
  expect((await fetch(app.url + base() + '/campaigns', { method: 'POST' })).status).toBe(403);
  expect(await admin("SELECT id FROM audit_logs WHERE action='outreach.sent'")).toHaveLength(2);
});
it('rechecks withdrawal immediately before delivery', async () => {
  const { permission } = await ready();
  await post('/contacts/' + contact + '/permissions/' + permission + '/withdraw');
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('blocked');
  expect(sent).toHaveLength(0);
  expect((await admin('SELECT eligibility FROM outreach_attempts'))[0]?.eligibility).toBe('ineligible');
});
it('pauses on failed sender checks and cancels outstanding jobs', async () => {
  const { path } = await ready();
  await mailbox('dkim');
  expect((await post(path + '/resume')).status).toBe(409);
  await mailbox();
  expect((await post(path + '/resume')).status).toBe(201);
  expect((await post(path + '/pause')).status).toBe(201);
  expect((await post(path + '/cancel')).status).toBe(201);
  expect(await state()).toBe('cancelled');
  expect((await post(path + '/resume')).status).toBe(409);
});
it('does not retry unknown delivery and reconciles by Message-ID', async () => {
  const { path } = await ready();
  const sent = await start('timeout_found');
  await expect.poll(state, { timeout: 8000 }).toBe('delivery_unknown');
  expect((await post(path + '/resume')).status).toBe(409);
  const id = (await admin('SELECT id FROM enrollments'))[0]?.id;
  const url = '/enrollments/' + id + '/reconcile';
  const messageId = sent[0]!.idempotencyKey;
  expect((await post(url, { messageId: crypto.randomUUID() })).status).toBe(404);
  expect((await post(url, { messageId, outcome: 'found' })).status).toBe(422);
  expect(await state()).toBe('delivery_unknown');
  expect((await post(url, { messageId })).status).toBe(201);
  expect(await state()).toBe('completed');
  expect(sent).toHaveLength(1);
});
it('blocks suppression after enqueue and ignores duplicate work', async () => {
  await ready();
  await admin('SELECT outreach_schedule()');
  const [{ job_id: jobId }] = await admin('SELECT job_id FROM enrollments') as [{ job_id: string }];
  expect((await post('/suppressions', { kind: 'domain', value: 'example.test' })).status).toBe(201);
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('blocked');
  await worker!.queue.add('job', { jobId, workspaceId: a.workspaceId });
  await worker!.queue.add('job', { jobId, workspaceId: b.workspaceId });
  await expect.poll(async () => worker!.queue.getCompletedCount()).toBeGreaterThanOrEqual(3);
  expect(sent).toHaveLength(0);
  expect(await admin('SELECT eligibility FROM outreach_attempts')).toEqual([{ eligibility: 'suppressed' }]);
});
it('serializes the day-one mailbox ramp across concurrent recipients', async () => {
  const { path } = await prepare();
  await mailbox(); await policy();
  for (const id of [contact, await person('second@example.test', 'DE')]) { await allow(id); await approve(path, 1, id); }
  expect((await post(path + '/activate')).status).toBe(201);
  const sent = await start();
  await expect.poll(async () => (await admin('SELECT outcome FROM outreach_attempts')).length, { timeout: 8000 }).toBe(2);
  expect(sent).toHaveLength(1);
  expect(await admin("SELECT reason FROM enrollments WHERE state='scheduled'")).toEqual([{ reason: 'budget' }]);
});
it.each(['timeout', 'timeout_absent'] as const)('requires mailbox evidence before retrying %s', async response => {
  const { path } = await ready();
  const sent = await start(response);
  await expect.poll(state, { timeout: 8000 }).toBe('delivery_unknown');
  const id = (await admin('SELECT id FROM enrollments'))[0]?.id;
  await post('/enrollments/' + id + '/reconcile', { messageId: sent[0]!.idempotencyKey });
  if (response === 'timeout') {
    expect(await state()).toBe('delivery_unknown');
    expect((await post(path + '/resume')).status).toBe(409);
  } else {
    expect(await state()).toBe('scheduled');
    await post('/suppressions', { kind: 'email', value: 'buyer@example.test' });
    expect((await post(path + '/resume')).status).toBe(409);
  }
  expect(sent).toHaveLength(1);
});
it('honours a new block on the parent of the recipient company domain after activation', async () => {
  const signal = (await post('/signals', { sourceId: source, title: 'DEMO pumps', url: 'https://demo.test/news' })).body.id;
  const company = await post('/signals/' + signal + '/convert', { name: 'DEMO', domain: 'shop.demo.test', country: 'DE' });
  expect(company.status).toBe(201);
  await admin('UPDATE contacts SET company_id=$1 WHERE id=$2', [company.body.id, contact]);
  await ready();
  await post('/suppressions', { kind: 'domain', value: 'demo.test' });
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('blocked');
  expect(sent).toHaveLength(0);
});
it('does not deliver again after an interrupted worker attempt', async () => {
  await ready();
  await admin('SELECT outreach_schedule()');
  await admin("UPDATE jobs SET status='running',attempts=1 WHERE type='outreach.demo'");
  const sent = await start();
  await expect.poll(state, {timeout:8000}).toBe('delivery_unknown');
  expect(sent).toHaveLength(0);
});

it('stops every remaining step and treats multipart one-click as idempotent', async () => {
  await ready([0,24]);
  const sent = await start();
  await expect.poll(async()=> (await admin('SELECT step FROM enrollments'))[0]?.step).toBe(2);
  const msg = sent[0]!;
  const url = app.url+new URL(msg.headers['List-Unsubscribe']!.slice(1,-1)).pathname;
  const data = new FormData();
  data.append('List-Unsubscribe','One-Click');
  expect((await fetch(url,{method:'POST',body:data})).status).toBe(200);
  expect(await state()).toBe('unsubscribed');
  await admin("UPDATE enrollments SET due_at=now()");
  expect((await admin('SELECT outreach_schedule() AS queued'))[0]?.queued).toBe(0);
  expect(sent).toHaveLength(1);
});

it('never sends again when a campaign is paused and resumed over an interrupted attempt', async () => {
  const { path } = await ready();
  await admin('SELECT outreach_schedule()');
  // A worker claimed the job and was lost; its message may already have left.
  await admin("UPDATE jobs SET status='running',attempts=1 WHERE type='outreach.demo'");
  expect((await post(path + '/pause')).status).toBe(201);
  expect((await post(path + '/resume')).status).toBe(201);
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('delivery_unknown');
  expect(sent).toHaveLength(0);
});
it('keeps the daily ramp and the opt-out link after a contact is erased', async () => {
  const { path } = await ready();
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('completed');
  const url = app.url + new URL(sent[0]!.headers['List-Unsubscribe']!.slice(1, -1)).pathname;
  expect((await call('DELETE', '/contacts/' + contact)).status).toBe(204);
  expect((await fetch(url)).status).toBe(200);
  expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })).status).toBe(200);
  expect(await admin('SELECT outcome, draft_id FROM outreach_attempts')).toEqual([{ outcome: 'sent', draft_id: null }]);
  // The erased recipient's message still counts against the day-one ramp.
  const other = await person('second@example.test', 'DE');
  expect((await post(path + '/pause')).status).toBe(409);
  await allow(other);
  await admin("UPDATE campaigns SET state='draft'");
  await approve(path, 1, other);
  expect((await post(path + '/activate')).status).toBe(201);
  await expect.poll(async () => (await admin('SELECT reason FROM enrollments'))[0]?.reason, { timeout: 8000 }).toBe('budget');
  expect(sent).toHaveLength(1);
});
it('does not tell a member which recipient opted out or was blocked', async () => {
  const { path } = await ready();
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('completed');
  await admin("UPDATE enrollments SET state='unsubscribed'");
  const shown = async (client: Client) => (await call('GET', path, undefined, client)).body.items[0].enrollments[0];
  expect((await shown(a.owner)).state).toBe('unsubscribed');
  expect(await shown(member)).toMatchObject({ state: 'stopped', reason: null, eligibility: 'unknown' });
  expect(sent).toHaveLength(1);
});

it('includes the messages and delivery results in the person’s export', async () => {
  await ready();
  const sent = await start();
  await expect.poll(state, { timeout: 8000 }).toBe('completed');
  const { messages } = (await call('GET', '/contacts/' + contact + '/export')).body;
  expect(messages).toMatchObject([{ address: 'buyer@example.test', step: 1, subject: copy.subject, body: copy.body, decision: 'approved', outcome: 'sent' }]);
  expect(JSON.stringify(messages)).not.toContain('hash');
  expect(sent).toHaveLength(1);
});

it('reports the agent’s send status from its campaign', async () => {
  const { path } = await ready();
  const sendStatus = async (client: Client = a.owner) => (await call('GET', '/agents', undefined, client)).body.items[0].campaignState;
  expect(await sendStatus()).toBe('active');
  expect(await sendStatus(member)).toBe('active');
  await post(path + '/pause');
  expect(await sendStatus()).toBe('paused');
});

it('reconciles a restored backup: erasures and blocks made since stay, and nothing revoked or pending comes back (G8, R-39)', async () => {
  const workspace = a.workspaceId;
  const { path } = await ready();
  await post(path + '/enroll', { contactId: contact });
  await post(path + '/activate');
  const gone = await person('gone@example.test', 'DE');
  const webhook = (await post('/sources', { name: 'Hook', kind: 'webhook' })).body.id as string;
  expect((await post('/sources/' + webhook + '/webhook-secret')).status).toBe(200);
  await post('/invitations', { email: 'later@example.test', role: 'member' });
  const [row] = await admin<Record<string, unknown>>('SELECT * FROM contacts WHERE id = $1', [gone]);

  // After the backup: one person is erased and a domain is blocked.
  expect((await post('/contacts/' + gone + '/erasure')).status).toBe(204);
  expect((await post('/suppressions', { kind: 'domain', value: 'blocked.example.test' })).status).toBe(201);
  const taken = await ledger(urls.migrator);
  expect(JSON.stringify(taken)).not.toContain('gone@example.test');

  // The restore brings the backup's state back.
  const names = Object.keys(row!);
  await admin(`INSERT INTO contacts (${names.join()}) VALUES (${names.map((_, i) => '$' + (i + 1)).join()})`, names.map((name) => row![name]));
  await admin('DELETE FROM suppression_entries');
  await admin("DELETE FROM audit_logs WHERE action = 'contact.erased'");

  // What a person may have withdrawn, paused or turned off since the backup, as the backup still shows it.
  await admin("UPDATE agents SET status = 'running' WHERE workspace_id = $1", [workspace]);
  await admin("INSERT INTO ai_providers (id, workspace_id, kind, display_name, enabled) VALUES (gen_random_uuid(), $1, 'openai', 'DEMO', true)", [workspace]);

  const request = { ledger: taken, operator: 'Synthetic Operator', reason: 'restore rehearsal' };
  const dry = await reconcile(urls.migrator, request);
  expect([dry.applied, dry.erased]).toEqual([false, 1]);
  expect((await admin('SELECT 1 FROM contacts WHERE id = $1', [gone])).length).toBe(1);

  const done = await reconcile(urls.migrator, { ...request, confirm: true, acceptLostAfter: taken.takenAt });
  expect(done).toMatchObject({ applied: true, erased: 1, blocked: 2 });
  expect(done.owners).toContainEqual({ workspaceId: workspace, role: 'owner', email: a.email });
  const one = async (sql: string) => (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`))[0]!.n;
  expect(await one(`contacts WHERE id = '${gone}'`)).toBe(0);
  expect(await one(`processing_records WHERE contact_id = '${gone}'`)).toBe(0);
  expect(await one('suppression_entries')).toBe(2);
  expect(await one('sessions')).toBe(0);
  expect(await one('invitations WHERE revoked_at IS NULL AND accepted_at IS NULL')).toBe(0);
  expect(await one(`signal_sources WHERE id = '${webhook}' AND webhook_issued_by_id IS NULL AND webhook_version > 1000`)).toBe(1);
  expect(await one("campaigns WHERE state = 'active'")).toBe(0);
  expect(await one("enrollments WHERE state IN ('queued','scheduled','sending','delivery_unknown')")).toBe(0);
  expect(await one('demo_mailboxes WHERE connected')).toBe(0);
  // Consent or permission withdrawn after the backup would otherwise count again.
  expect(await one('contact_permissions WHERE withdrawn_at IS NULL AND voided_at IS NULL')).toBe(0);
  expect(await one("agents WHERE status = 'running'")).toBe(0);
  expect(await one('ai_providers WHERE enabled')).toBe(0);
  // Applying it again changes nothing more.
  expect(await reconcile(urls.migrator, { ...request, confirm: true, acceptLostAfter: taken.takenAt })).toMatchObject({ erased: 0, blocked: 0 });
  await expect(reconcile(urls.app, request)).rejects.toThrow(/migration connection/);
});
