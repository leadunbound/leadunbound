/** SF-16: the signed first-party webhook. Synthetic records only; the sender is this test. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ledger, reconcile } from '@osp/database/restore';
import { startWorker } from '@osp/worker';
import { webhookSignature } from '../../apps/api/src/webhook-signature.js';
import { urls, valkeyUrl, SUPPRESSION_KEY, WEBHOOK_KEY } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let sourceId: string;
let secret: string;
let events = 0;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  sourceId = await source();
  secret = await issue(sourceId);
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
async function source(kind = 'webhook', tenant = a, name = 'Own system') {
  const response = await tenant.owner.request('POST', `${base(tenant)}/sources`, { name, kind });
  expect(response.status).toBe(201);
  return response.body.id as string;
}
async function issue(id: string, client: Client = a.owner, tenant = a) {
  const response = await client.request('POST', `${base(tenant)}/sources/${id}/webhook-secret`);
  expect([response.status, response.body.error?.message]).toEqual([200, undefined]);
  return response.body.secret as string;
}

interface Sending {
  secret?: string;
  eventId?: string;
  timestamp?: number;
  workspaceId?: string;
  source?: string;
  /** Sent instead of the bytes that were signed. */
  sent?: string;
  headers?: Record<string, string | undefined>;
  url?: string;
}
/** A request as the workspace's own system makes it: no cookie and no Origin. */
async function send(payload: unknown, given: Sending = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const eventId = given.eventId ?? `evt-${++events}`;
  const timestamp = String(given.timestamp ?? Math.floor(Date.now() / 1000));
  const headers = {
    'content-type': 'application/json',
    'x-osp-timestamp': timestamp,
    'x-osp-event-id': eventId,
    'x-osp-signature': webhookSignature(given.secret ?? secret, timestamp, eventId, Buffer.from(body)),
    ...given.headers,
  };
  const response = await fetch(`${given.url ?? app.url}/api/v1/workspaces/${given.workspaceId ?? a.workspaceId}/webhooks/signals/${given.source ?? sourceId}`, {
    method: 'POST',
    headers: Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    body: given.sent ?? body,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const signalEvent = (more: Record<string, unknown> = {}) => ({
  type: 'signal.received',
  signal: { title: 'Acme opens a plant', url: 'https://acme.example.test/news', eventDate: day(2), country: 'DE', ...more },
});
const contactEvent = (more: Record<string, unknown> = {}) => ({
  type: 'contact.received',
  contact: { email: 'erika@acme.example.test', firstName: 'Erika', basis: 'consent', ...more },
});
const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);
const stored = async () => [await count('signals'), await count('contacts'), await count('processing_records'), await count('webhook_events')];
const NOTHING = [0, 0, 0, 0];
const refusal = { error: { code: 'webhook_refused', message: 'The request was not accepted' } };

describe('the webhook secret', () => {
  it('is issued by owners and admins only, once per response, and is not stored', async () => {
    expect((await member.request('POST', `${base()}/sources/${sourceId}/webhook-secret`)).status).toBe(403);
    expect((await member.request('DELETE', `${base()}/sources/${sourceId}/webhook-secret`)).status).toBe(403);
    expect((await b.owner.request('POST', `${base(b)}/sources/${sourceId}/webhook-secret`)).status).toBe(404);
    const issued = await a.owner.request('POST', `${base()}/sources/${sourceId}/webhook-secret`);
    expect(issued.body).toEqual({ secret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), version: 2, path: `${base()}/webhooks/signals/${sourceId}` });
    expect(issued.headers.get('cache-control')).toBe('no-store');
    const shown = await a.owner.request('GET', `${base()}/sources/${sourceId}`);
    expect(JSON.stringify(shown.body)).not.toContain(issued.body.secret);
    const rows = await admin('SELECT row_to_json(s)::text AS row FROM signal_sources s');
    expect(JSON.stringify(rows)).not.toContain(issued.body.secret);
    const audit = await admin<{ action: string }>("SELECT action FROM audit_logs WHERE action LIKE 'webhook.%'");
    expect(audit.map((entry) => entry.action)).toEqual(['webhook.secret_issued', 'webhook.secret_issued']);
  });

  it('is for webhook sources only', async () => {
    const manual = await source('manual', a, 'Manual');
    const response = await a.owner.request('POST', `${base()}/sources/${manual}/webhook-secret`);
    expect([response.status, response.body.error.code]).toEqual([409, 'not_a_webhook_source']);
  });

  it('is replaced by rotation and ended by revocation, for that source only', async () => {
    const other = await source('webhook', a, 'Second system');
    const otherSecret = await issue(other);
    const next = await issue(sourceId);
    expect((await send(signalEvent())).status).toBe(401);
    expect((await send(signalEvent(), { secret: next })).status).toBe(202);
    expect((await a.owner.request('DELETE', `${base()}/sources/${sourceId}/webhook-secret`)).status).toBe(204);
    expect((await send(signalEvent(), { secret: next })).status).toBe(401);
    expect((await send(signalEvent(), { secret: otherSecret, source: other })).status).toBe(202);
    // A later issue does not bring an earlier secret back.
    const again = await issue(sourceId);
    expect([next, secret]).not.toContain(again);
    expect((await send(signalEvent(), { secret: next })).status).toBe(401);
    expect((await send(signalEvent(), { secret: again })).status).toBe(202);
  });

  // R-39: a backup holds the version and issuer of a secret that was revoked or replaced after it was taken.
  it.each([['with', true], ['without', false]])('that a restored database still holds is refused after reconciling, %s a ledger', async (_, withLedger) => {
    expect((await send(signalEvent())).status).toBe(202);
    const taken = withLedger ? await ledger(urls.migrator) : null;
    await reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'restore test', confirm: true, acceptLostAfter: taken?.takenAt ?? 'backup' });
    expect((await send(signalEvent())).status).toBe(401);
    // A new secret, issued by a person, works; the earlier one stays refused.
    await a.owner.signIn('owner-a@example.test');
    expect((await send(signalEvent(), { secret: await issue(sourceId) })).status).toBe(202);
    expect((await send(signalEvent())).status).toBe(401);
  });

  it('cannot be turned back by the application database role', async () => {
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [a.workspaceId]);
      await client.query("SELECT set_config('app.user_id', (SELECT user_id FROM memberships WHERE workspace_id = $1 AND role = 'owner'), true)", [a.workspaceId]);
      await expect(client.query('UPDATE signal_sources SET webhook_version = 0 WHERE id = $1', [sourceId])).rejects.toThrow(/webhook version/);
    } finally {
      await client.end();
    }
  });
});

describe('a signed request', () => {
  it('stores a signal with origin webhook, through the source rules', async () => {
    const response = await send(signalEvent());
    expect(response).toEqual({ status: 202, body: { status: 'accepted' } });
    const [signal] = (await a.owner.request('GET', `${base()}/signals`)).body.items;
    expect(signal).toMatchObject({ title: 'Acme opens a plant', firstOrigin: 'webhook', country: 'DE', countrySource: 'stated', sources: [{ sourceId, origin: 'webhook' }] });
    expect((await b.owner.request('GET', `${base(b)}/signals`)).body.items).toEqual([]);
    expect(await count("audit_logs WHERE action = 'signal.created'")).toBe(1);
  });

  it('counts what an exclusion rule keeps out, and stores nothing of it', async () => {
    expect((await a.owner.request('POST', `${base()}/sources/${sourceId}/exclusions`, { field: 'keyword', value: 'plant' })).status).toBe(201);
    expect((await send(signalEvent())).status).toBe(202);
    expect(await count('signals')).toBe(0);
    expect((await admin<{ n: number }>('SELECT excluded_count AS n FROM source_exclusions'))[0]!.n).toBe(1);
  });

  it('stores a contact with its stated basis and the issuer, and grants no eligibility', async () => {
    expect((await send(contactEvent({ collectedOn: day(3) }))).status).toBe(202);
    const [contact] = (await a.owner.request('GET', `${base()}/contacts`)).body.items;
    expect(contact).toMatchObject({ email: 'erika@acme.example.test', firstOrigin: 'webhook', verification: 'unverified' });
    expect(contact.countrySource).toBe(contact.country ? 'stated' : null);
    const held = (await a.owner.request('GET', `${base()}/contacts/${contact.id}`)).body;
    const owner = (await admin<{ id: string }>("SELECT user_id AS id FROM memberships WHERE workspace_id = $1 AND role = 'owner'", [a.workspaceId]))[0]!.id;
    expect(held.processing).toMatchObject([{ basis: 'consent', origin: 'webhook', sourceId, recordedBy: owner }]);
    // The same contact in another event adds neither a contact nor a second record.
    expect((await send(contactEvent({ collectedOn: day(3) }))).status).toBe(202);
    expect([await count('contacts'), await count('processing_records')]).toEqual([1, 1]);
    expect(await count("audit_logs WHERE action = 'contact.created'")).toBe(1);
  });

  it('marks a contact’s country as stated unless the event says it was entered', async () => {
    expect((await send(contactEvent({ country: 'DE', language: 'de', languageSource: 'entered' }))).status).toBe(202);
    const [contact] = (await a.owner.request('GET', `${base()}/contacts`)).body.items;
    expect(contact).toMatchObject({ countrySource: 'stated', languageSource: 'entered' });
  });

  it('answers a blocked contact as any other, and stores nothing of it', async () => {
    expect((await a.owner.request('POST', `${base()}/suppressions`, { kind: 'email', value: 'erika@acme.example.test' })).status).toBe(201);
    expect(await send(contactEvent())).toEqual({ status: 202, body: { status: 'accepted' } });
    expect([await count('contacts'), await count('processing_records')]).toEqual([0, 0]);
  });

  it.each([
    ['no legal basis', contactEvent({ basis: undefined })],
    ['an unknown legal basis', contactEvent({ basis: 'because' })],
    ['eligibility', contactEvent({ eligibility: 'eligible' })],
    ['verification', contactEvent({ verification: 'provider_verified' })],
    ['nobody', contactEvent({ email: undefined, firstName: undefined })],
    ['a future collection date', contactEvent({ collectedOn: day(-2) })],
    ['a company that is not the workspace’s', contactEvent({ companyId: '33333333-3333-4333-8333-333333333333' })],
    ['its own source', signalEvent({ sourceId: '33333333-3333-4333-8333-333333333333' })],
    ['no title', signalEvent({ title: undefined })],
    ['another type', { type: 'message.sent', signal: {} }],
    ['an added field', { ...signalEvent(), extra: true }],
    ['no JSON', 'not json'],
  ])('with %s is refused, stores nothing and keeps the event id free', async (_, payload) => {
    const response = await send(payload, { eventId: 'evt-fixed' });
    expect([response.status, response.body.error.code]).toEqual([422, 'validation_failed']);
    expect(await stored()).toEqual(NOTHING);
    expect((await send(signalEvent(), { eventId: 'evt-fixed' })).status).toBe(202);
  });

  it('for a contact past retention stores nothing', async () => {
    const response = await send(contactEvent({ collectedOn: day(400) }));
    expect([response.status, response.body.error.code]).toEqual([409, 'past_retention']);
    expect(await stored()).toEqual(NOTHING);
  });
});

describe('a request that is not authentic', () => {
  const now = () => Math.floor(Date.now() / 1000);

  it.each<[string, () => Sending]>([
    ['another secret', () => ({ secret: 'x'.repeat(43) })],
    ['an altered body', () => ({ sent: JSON.stringify(signalEvent({ title: 'Altered' })) })],
    ['a reformatted body', () => ({ sent: JSON.stringify(signalEvent(), null, 2) })],
    ['another timestamp than signed', () => ({ headers: { 'x-osp-timestamp': String(now() - 1) } })],
    ['another event id than signed', () => ({ headers: { 'x-osp-event-id': 'evt-other' } })],
    ['an expired timestamp', () => ({ timestamp: now() - 301 })],
    ['a future timestamp', () => ({ timestamp: now() + 310 })],
    ['no signature', () => ({ headers: { 'x-osp-signature': undefined } })],
    ['no timestamp', () => ({ headers: { 'x-osp-timestamp': undefined } })],
    ['no event id', () => ({ headers: { 'x-osp-event-id': undefined } })],
    ['an event id that could shift the signed parts', () => ({ eventId: 'evt.1' })],
    ['an unknown source', () => ({ source: '33333333-3333-4333-8333-333333333333' })],
    ['a malformed source', () => ({ source: 'x' })],
    ['an unknown workspace', () => ({ workspaceId: '33333333-3333-4333-8333-333333333333' })],
    ['another workspace', () => ({ workspaceId: b.workspaceId })],
  ])('with %s gets the one refusal and stores nothing', async (_, given) => {
    expect(await send(signalEvent(), given())).toEqual({ status: 401, body: refusal });
    expect(await stored()).toEqual(NOTHING);
  });

  it('cannot use one workspace’s secret for another’s source', async () => {
    const theirs = await source('webhook', b);
    await issue(theirs, b.owner, b);
    expect(await send(signalEvent(), { workspaceId: b.workspaceId, source: theirs })).toEqual({ status: 401, body: refusal });
    expect(await stored()).toEqual(NOTHING);
  });

  it('is refused for a source with no secret', async () => {
    const bare = await source('webhook', a, 'No secret');
    expect(await send(signalEvent(), { source: bare })).toEqual({ status: 401, body: refusal });
  });

  it('is refused when too large or compressed', async () => {
    expect((await send(JSON.stringify({ pad: 'x'.repeat(70_000) }))).status).toBe(413);
    expect((await send(signalEvent(), { headers: { 'content-encoding': 'gzip' } })).status).toBe(415);
    expect(await stored()).toEqual(NOTHING);
  });
});

describe('replay', () => {
  it('refuses an event id that was accepted, however it is signed, and records it once', async () => {
    const timestamp = Math.floor(Date.now() / 1000);
    expect((await send(signalEvent(), { eventId: 'evt-r', timestamp })).status).toBe(202);
    for (const again of [{ eventId: 'evt-r', timestamp }, { eventId: 'evt-r', timestamp: timestamp + 2 }]) {
      const response = await send(signalEvent({ title: 'Other' }), again);
      expect([response.status, response.body.error.code]).toEqual([409, 'event_already_received']);
    }
    expect(await count('signals')).toBe(1);
  });

  it('processes one of two deliveries that arrive together', async () => {
    const answers = await Promise.all([send(contactEvent(), { eventId: 'evt-c' }), send(contactEvent(), { eventId: 'evt-c' })]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([202, 409]);
    expect([await count('contacts'), await count('processing_records')]).toEqual([1, 1]);
  });

  it('keeps event ids per source, as hashes, for a day', async () => {
    const other = await source('webhook', a, 'Second system');
    const otherSecret = await issue(other);
    expect((await send(signalEvent(), { eventId: 'evt-s' })).status).toBe(202);
    expect((await send(signalEvent(), { eventId: 'evt-s', source: other, secret: otherSecret })).status).toBe(202);
    expect(JSON.stringify(await admin('SELECT event_hash FROM webhook_events'))).not.toContain('evt-s');
    await admin("UPDATE webhook_events SET received_at = now() - interval '25 hours' WHERE source_id = $1", [other]);
    const worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `webhooks-${process.pid}-${Date.now()}` });
    try {
      await worker.purge();
      expect(await count('webhook_events')).toBe(1);
    } finally {
      await worker.queue.obliterate({ force: true });
      await worker.close();
    }
  });
});

describe('who may deliver', () => {
  it('stores no contact while the blocklist cannot be checked', async () => {
    const unchecked = await startApp(false, [], undefined, undefined, false, null);
    try {
      const response = await send(contactEvent(), { url: unchecked.url });
      expect([response.status, response.body.error.code]).toEqual([409, 'blocklist_unavailable']);
      expect(await stored()).toEqual(NOTHING);
    } finally {
      await unchecked.close();
    }
  });

  it('refuses events once the issuer is no longer an owner or admin, until someone else rotates', async () => {
    const admin2 = await addMember(app, a.owner, a.workspaceId, 'a@example.test', 'admin');
    const theirs = await issue(sourceId, admin2.client);
    await admin("UPDATE memberships SET role = 'member' WHERE user_id = (SELECT id FROM users WHERE email = 'a@example.test')");
    const refused = await send(contactEvent(), { secret: theirs });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'permission_lost']);
    expect(await stored()).toEqual(NOTHING);
    expect((await send(contactEvent(), { secret: await issue(sourceId) })).status).toBe(202);
  });

  it('exempts only the webhook from the same-origin rule', async () => {
    const without = async (path: string) =>
      (await fetch(`${app.url}${path}`, { method: 'POST', headers: { cookie: a.owner.cookie, 'content-type': 'application/json' }, body: '{}' })).status;
    expect(await without(`${base()}/contacts`)).toBe(403);
    expect(await without(`${base()}/sources/${sourceId}/webhook-secret`)).toBe(403);
    expect(await without(`${base()}/webhooks/signals/${sourceId}/x`)).not.toBe(202);
    // A session is no substitute for a signature.
    expect(await without(`${base()}/webhooks/signals/${sourceId}`)).toBe(401);
    expect((await a.owner.request('GET', `${base()}/webhooks/signals/${sourceId}`)).status).toBe(404);
  });

  it('is rate limited before anything is verified', async () => {
    const limited = await startApp(true);
    try {
      const statuses = [];
      for (let n = 0; n < 61; n++) statuses.push((await send(signalEvent(), { url: limited.url, secret: 'wrong' })).status);
      expect([statuses[59], statuses[60]]).toEqual([401, 429]);
    } finally {
      await limited.close();
    }
  });

  it('is refused when no signing key is configured, and a short key stops the API', async () => {
    const keyless = await startApp(false, [], undefined, undefined, false, SUPPRESSION_KEY, false, null);
    try {
      expect(await send(signalEvent(), { url: keyless.url })).toEqual({ status: 401, body: refusal });
      const client = new (a.owner.constructor as new (url: string) => Client)(keyless.url);
      await client.signIn(a.email);
      const response = await client.request('POST', `${base()}/sources/${sourceId}/webhook-secret`);
      expect([response.status, response.body.error.code]).toEqual([409, 'webhooks_unavailable']);
    } finally {
      await keyless.close();
    }
    await expect(startApp(false, [], undefined, undefined, false, SUPPRESSION_KEY, false, WEBHOOK_KEY.slice(0, 31))).rejects.toThrow(/WEBHOOK_SIGNING_KEY/);
  });
});
