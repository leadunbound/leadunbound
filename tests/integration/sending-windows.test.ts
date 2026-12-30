/** DEMO synthetic G15: sending windows. Monday to Friday, 09:00 to 17:00 by default, in the workspace's time zone. */
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, admin, createTenantB, openWindow, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
let sent: unknown[] = [];

beforeAll(async () => { app = await startApp(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  sent = [];
});
afterEach(async () => { await worker?.close(); worker = undefined; });
afterAll(async () => { await app.close(); });

const path = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, route: string, body?: unknown, client: Client = a.owner) => client.request(method, path() + route, body);
const post = (route: string, data: unknown = {}, client?: Client) => call('POST', route, data, client);
const setWindow = (body: unknown, client?: Client) => call('PUT', '/sending-window', body, client);

/** A window that excludes today, wherever "now" falls. */
const closeWindow = () => {
  const tomorrow = (new Date().getUTCDay() % 7) + 1;
  return admin("UPDATE sending_windows SET timezone = 'UTC', days = ARRAY[$1::int], opens = '00:00', closes = '24:00'", [tomorrow]);
};

async function campaign() {
  const source = (await post('/sources', { name: 'Intake', kind: 'manual' })).body.id;
  const contact = (await post('/contacts', { sourceId: source, basis: 'legitimate_interests', email: 'buyer@example.test', country: 'DE' })).body.id;
  const agentId = (await post('/agents', { name: 'DEMO' })).body.id;
  const c = await post('/campaigns', { agentId, goal: 'Demo', tone: 'Formal', language: 'en', delays: [0], budget: 3 });
  const route = '/campaigns/' + c.body.id;
  await post('/mailbox', { connected: true, fixture: 'pass', dailyLimit: 3 });
  await post('/eligibility-policies', { jurisdiction: 'DE', channel: 'email', permittedBases: ['legitimate_interests'], consentEvidenceRequired: false, legalReviewer: 'Synthetic Reviewer', reviewedOn: '2026-12-01' });
  await post('/leads/' + contact + '/review', { decision: 'approve' });
  await post('/contacts/' + contact + '/permissions', { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO'] });
  const draft = await post(route + '/drafts', { contactId: contact, step: 1, subject: 'DEMO', body: 'Would a demo help?' });
  await post('/drafts/' + draft.body.id + '/approve');
  return route;
}
const start = async () => {
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'window-' + crypto.randomUUID(), pollMs: 50, demoMailbox: (message) => { sent.push(message); return 'accepted'; } });
};
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const enrollment = async () => (await admin('SELECT state, reason FROM enrollments'))[0];

describe('the window itself', () => {
  it('is Monday to Friday, 09:00 to 17:00 by default, by the clock of the configured time zone', async () => {
    expect((await setWindow({ timezone: 'Europe/Athens' })).status).toBe(200);
    expect((await call('GET', '/sending-window')).body).toMatchObject({ configured: true, timezone: 'Europe/Athens', days: [1, 2, 3, 4, 5], opens: '09:00', closes: '17:00' });
    const open = async (moment: string) => (await admin<{ open: boolean }>('SELECT window_open($1, $2) AS open', [a.workspaceId, moment]))[0]!.open;
    // Monday 4 January 2027: Athens is two hours ahead of UTC.
    expect(await open('2027-01-04T06:59:59Z')).toBe(false);
    expect(await open('2027-01-04T07:00:00Z')).toBe(true);
    expect(await open('2027-01-04T14:59:59Z')).toBe(true);
    expect(await open('2027-01-04T15:00:00Z')).toBe(false);
    // Saturday.
    expect(await open('2027-01-09T10:00:00Z')).toBe(false);
    // Summer time: three hours ahead.
    expect(await open('2027-07-05T06:00:00Z')).toBe(true);
    expect(await open('2027-07-05T14:00:00Z')).toBe(false);
  });

  it('is closed for a workspace without a time zone', async () => {
    expect((await call('GET', '/sending-window')).body).toMatchObject({ configured: false, days: [1, 2, 3, 4, 5], opens: '09:00', closes: '17:00' });
    expect((await admin<{ open: boolean }>('SELECT window_open($1, $2) AS open', [a.workspaceId, '2027-01-04T10:00:00Z']))[0]!.open).toBe(false);
  });

  it('is set by an Owner or Admin of that workspace only, with a real time zone and hours', async () => {
    expect((await setWindow({ timezone: 'Europe/Athens' }, member)).status).toBe(403);
    expect((await b.owner.request('PUT', path() + '/sending-window', { timezone: 'UTC' })).status).toBe(404);
    for (const body of [
      { timezone: 'Mars/Olympus' }, { timezone: 'UTC', days: [] }, { timezone: 'UTC', days: [0] }, { timezone: 'UTC', days: [8] },
      { timezone: 'UTC', opens: '17:00', closes: '09:00' }, { timezone: 'UTC', opens: '9' }, { timezone: 'UTC', closes: '24:30' },
    ]) expect((await setWindow(body)).status, JSON.stringify(body)).toBe(422);
    expect((await setWindow({ timezone: 'UTC', days: [6, 7, 6], opens: '00:00', closes: '24:00' })).body).toMatchObject({ days: [6, 7], closes: '24:00' });
    expect((await call('GET', '/sending-window', undefined, member)).body).toMatchObject({ timezone: 'UTC' });
    expect(await admin("SELECT action FROM audit_logs WHERE action = 'sending_window.changed'")).toHaveLength(1);
  });
});

describe('the send guard', () => {
  it('does not activate a campaign before the time zone is set', async () => {
    const route = await campaign();
    const refused = await post(route + '/activate');
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('time zone');
    await openWindow(a.workspaceId);
    expect((await post(route + '/activate')).status).toBe(201);
  });

  it('sends nothing outside the window, and sends when it opens', async () => {
    const route = await campaign();
    await openWindow(a.workspaceId);
    await closeWindow();
    expect((await post(route + '/activate')).status).toBe(201);
    await start();
    await pause(1000);
    expect(sent).toEqual([]);
    expect(await admin("SELECT id FROM jobs WHERE type = 'outreach.demo'")).toEqual([]);
    await openWindow(a.workspaceId);
    await expect.poll(async () => (await enrollment())?.state, { timeout: 8000 }).toBe('completed');
    expect(sent).toHaveLength(1);
  });

  it('asks again immediately before sending, and waits without pausing the campaign', async () => {
    const route = await campaign();
    await openWindow(a.workspaceId);
    expect((await post(route + '/activate')).status).toBe(201);
    // Queued while open; the window closes before the worker takes it.
    expect((await admin<{ n: number }>('SELECT outreach_schedule() AS n'))[0]!.n).toBe(1);
    await closeWindow();
    await start();
    await expect.poll(enrollment, { timeout: 8000 }).toEqual({ state: 'scheduled', reason: 'sending_window' });
    await pause(500);
    expect(sent).toEqual([]);
    expect(await admin('SELECT outcome, reasons FROM outreach_attempts')).toEqual([{ outcome: 'blocked', reasons: ['sending_window'] }]);
    expect((await admin('SELECT state FROM campaigns'))[0]).toEqual({ state: 'active' });
    await openWindow(a.workspaceId);
    await expect.poll(async () => (await enrollment())?.state, { timeout: 8000 }).toBe('completed');
    expect(sent).toHaveLength(1);
  });
});
