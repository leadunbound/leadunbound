/** DEMO synthetic P06: analytics that reconcile with the records, audit and activity export, signed webhooks, OpenAPI. */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { certificate } from '../fixtures/smtp.js';
import type { AddressInfo } from 'node:net';
import { startWorker } from '@osp/worker';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { CREDENTIAL_KEYS, urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
const received: { headers: IncomingHttpHeaders; body: string; path: string }[] = [];
let answer = 200;
const receiver = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    received.push({ headers: request.headers, body: Buffer.concat(chunks).toString('utf8'), path: request.url ?? '' });
    response.writeHead(answer).end();
  });
});

beforeAll(async () => {
  await new Promise<void>((done) => receiver.listen(0, '127.0.0.1', done));
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  received.length = 0;
  answer = 200;
});
afterEach(async () => { await worker?.close(); worker = undefined; });
afterAll(async () => { await app.close(); receiver.close(); });

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
/** A file answer is read as text: the test client parses JSON only. */
const file = async (path: string, client: Client = a.owner) => {
  const response = await fetch(app.url + base() + path, { headers: { cookie: client.cookie } });
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
};

/** Attempts as the worker records them, so the sums have known parts. */
async function attempts() {
  const [agent] = [(await call('POST', '/agents', { name: 'DEMO' })).body.id as string];
  const [campaign] = await admin("INSERT INTO campaigns(workspace_id,agent_id,goal,tone,language,delays,budget) VALUES($1,$2,'Demo','Formal','en','{0}',1) RETURNING id", [a.workspaceId, agent]);
  const add = (outcome: string, extra = '') => admin(`INSERT INTO outreach_attempts(id,workspace_id,campaign_id,outcome,mailbox_proof,eligibility,reasons${extra ? ',' + extra : ''})
    VALUES(gen_random_uuid(),$1,$2,$3,'unknown','eligible','{}'${extra ? ',now()' : ''})`, [a.workspaceId, campaign!.id, outcome]);
  await add('sent');
  await add('sent', 'replied_at');
  await add('sent', 'bounced_at');
  await add('sent', 'unsubscribed_at');
  await add('delivery_unknown', 'replied_at');
  await add('blocked');
}

it('reports counts that reconcile with the recorded attempts, and withholds opt-outs from a Member', async () => {
  await attempts();
  const shown = (await call('GET', '/analytics')).body;
  expect(shown.messages).toEqual({ sent: 4, deliveryUnknown: 1, notAccepted: 0, blocked: 1 });
  expect(shown).toMatchObject({ replied: 1, bounced: 1, unsubscribed: 1 });
  expect((await call('GET', '/analytics', undefined, member)).body).toMatchObject({ messages: { sent: 4, blocked: null }, unsubscribed: null });
  expect((await call('GET', '/analytics?from=2020-01-01&to=2020-01-31')).body.messages.sent).toBe(0);
  expect((await call('GET', '/analytics?from=yesterday')).status).toBe(422);
  expect((await b.owner.request('GET', base() + '/analytics')).status).toBe(404);
});

it('counts contacts by the origin that first brought them', async () => {
  const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email: 'buyer@example.test' });
  expect((await call('GET', '/analytics')).body.contactsByFirstOrigin).toEqual([{ origin: 'manual', count: 1 }]);
});

it('gives Owners and Admins the audit trail and its export, and nobody else', async () => {
  await call('POST', '/sources', { name: 'Intake', kind: 'manual' });
  expect((await call('GET', '/audit', undefined, member)).status).toBe(403);
  expect((await file('/audit/export', member)).status).toBe(403);
  const first = (await call('GET', '/audit?limit=1')).body;
  expect(first.items).toHaveLength(1);
  const second = (await call('GET', '/audit?limit=1&before=' + first.next)).body;
  expect(second.items[0].id).not.toBe(first.items[0].id);
  expect((await call('GET', '/audit?action=source.created')).body.items.map((i: { action: string }) => i.action)).toEqual(['source.created']);
  const csv = await file('/audit/export');
  expect(csv).toMatchObject({ status: 200, type: 'text/csv; charset=utf-8' });
  expect(csv.text).toContain('source.created');
  expect((await admin("SELECT id FROM audit_logs WHERE action='audit.exported'"))).toHaveLength(1);
  expect((await b.owner.request('GET', base() + '/audit')).status).toBe(404);
});

it('reports and exports activity with the visibility of the feed, and lists runner tasks for managers', async () => {
  await call('POST', '/sources', { name: 'Intake', kind: 'manual' });
  await call('POST', '/agents', { name: 'DEMO' });
  const providerId = crypto.randomUUID();
  await admin("INSERT INTO ai_providers (id, workspace_id, kind, display_name, enabled, credential_version) VALUES ($1,$2,'runner','Runner',true,0)", [providerId, a.workspaceId]);
  await admin(`INSERT INTO ai_tasks (id,workspace_id,task,idempotency_key,request_hash,provider_id,provider_kind,model,no_history,created_by_id,state,completed_at,error_code)
    VALUES (gen_random_uuid(),$1,'syntheticTest',gen_random_uuid(),'x',$2,'runner','m',false,$3,'failed',now(),'sign_in_required')`, [a.workspaceId, providerId, a.userId]);
  const feed = (await call('GET', '/activity?type=ai.task')).body.items;
  expect(feed).toMatchObject([{ type: 'ai.task', status: 'failed', entity: { type: 'ai_task' } }]);
  expect(JSON.stringify(feed)).not.toContain('sign_in');
  expect((await call('GET', '/activity?type=ai.task', undefined, member)).body.items).toEqual([]);
  const report = (await call('GET', '/activity/report')).body;
  expect(report.counts).toContainEqual({ type: 'source.created', count: 1 });
  const own = (await call('GET', '/activity/report', undefined, member)).body.counts.map((c: { type: string }) => c.type);
  expect(own).toContain('agent.created');
  expect(own).not.toContain('source.created');
  const csv = (await file('/activity/export', member)).text;
  expect(csv).toContain('agent.created');
  expect(csv).not.toContain('source.created');
});

const signal = async (source: string) => call('POST', '/signals', { sourceId: source, title: 'DEMO pumps', url: 'https://example.test/' + crypto.randomUUID() });
const deliver = async () => {
  worker = await startWorker({
    databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, credentialPrivateKey: CREDENTIAL_KEYS.privateKey,
    webhookTest: { resolve: async () => [{ address: '93.184.216.34', family: 4 }], dial: () => ({ address: '127.0.0.1', port: (receiver.address() as AddressInfo).port }) },
  });
};

it('posts a signed event with ids only, and retries it with the same id', async () => {
  const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  for (const url of ['http://hooks.example.test/x', 'https://hooks.example.test:8443/x', 'https://u:p@hooks.example.test/x', 'nope']) {
    expect((await call('POST', '/webhook-endpoints', { url })).status, url).toBe(422);
  }
  expect((await call('POST', '/webhook-endpoints', { url: 'https://hooks.example.test/in' }, member)).status).toBe(403);
  const added = await call('POST', '/webhook-endpoints', { url: 'https://hooks.example.test/in' });
  expect(added.status).toBe(201);
  const { secret } = added.body;
  const listed = (await call('GET', '/webhook-endpoints')).body;
  expect(JSON.stringify(listed)).not.toContain(secret);
  answer = 500;
  await deliver();
  await signal(source);
  await expect.poll(() => received.length, { timeout: 8000 }).toBe(1);
  answer = 200;
  await admin('UPDATE webhook_deliveries SET next_at=now()');
  await expect.poll(async () => (await admin('SELECT state FROM webhook_deliveries'))[0]?.state, { timeout: 8000 }).toBe('delivered');
  const [first, second] = received;
  expect(second!.headers['x-osp-event-id']).toBe(first!.headers['x-osp-event-id']);
  const { headers, body, path } = second!;
  expect(path).toBe('/in');
  // The contract a receiver was built against: these headers and fields, under the product's current name.
  expect(headers['user-agent']).toBe('LeadUnbound');
  expect(Object.keys(headers).filter((name) => name !== 'connection').sort()).toEqual(
    ['content-length', 'content-type', 'host', 'user-agent', 'x-osp-event-id', 'x-osp-signature', 'x-osp-timestamp']);
  expect(Object.keys(JSON.parse(body)).sort()).toEqual(['createdAt', 'data', 'id', 'type', 'workspaceId']);
  expect(headers['x-osp-signature']).toBe('v1=' + createHmac('sha256', secret).update(`${headers['x-osp-timestamp']}.${headers['x-osp-event-id']}.${body}`).digest('hex'));
  const event = JSON.parse(body);
  expect(event).toMatchObject({ type: 'signal.received', workspaceId: a.workspaceId, data: { type: 'signal' } });
  expect(body).not.toContain('pumps');
  expect((await call('DELETE', '/webhook-endpoints/' + added.body.id)).status).toBe(204);
  expect(await admin('SELECT id FROM webhook_deliveries')).toEqual([]);
});

it('gives up after six attempts, never follows to a private address and stays silent when off', async () => {
  const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  await call('POST', '/webhook-endpoints', { url: 'https://hooks.example.test/in' });
  await signal(source);
  // Off: nothing is claimed.
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, credentialPrivateKey: CREDENTIAL_KEYS.privateKey });
  await new Promise((done) => setTimeout(done, 500));
  expect((await admin('SELECT attempts FROM webhook_deliveries'))[0]?.attempts).toBe(0);
  await worker.close();
  await admin('UPDATE webhook_deliveries SET attempts=5');
  worker = await startWorker({
    databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, credentialPrivateKey: CREDENTIAL_KEYS.privateKey,
    webhookTest: { resolve: async () => [{ address: '10.0.0.5', family: 4 }], dial: () => ({ address: '127.0.0.1', port: (receiver.address() as AddressInfo).port }) },
  });
  await expect.poll(async () => (await admin('SELECT state FROM webhook_deliveries'))[0]?.state, { timeout: 8000 }).toBe('failed');
  expect(received).toEqual([]);
});

it('delivers over TLS, and to nobody whose certificate does not verify', async () => {
  const tls = certificate();
  const got: string[] = [];
  const secure = createTlsServer(tls, (request, response) => {
    got.push(request.url ?? '');
    response.end();
  });
  await new Promise<void>((done) => secure.listen(0, '127.0.0.1', done));
  try {
    const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
    await call('POST', '/webhook-endpoints', { url: 'https://localhost/in' });
    await signal(source);
    const seam = (ca?: string) => ({
      resolve: async () => [{ address: '93.184.216.34', family: 4 }], dial: () => ({ address: '127.0.0.1', port: (secure.address() as AddressInfo).port }), tls: ca ? { ca } : {},
    });
    const run = (ca?: string) => startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, credentialPrivateKey: CREDENTIAL_KEYS.privateKey, webhookTest: seam(ca) });
    // Its authority is unknown: nothing is sent.
    worker = await run();
    await expect.poll(async () => (await admin('SELECT attempts FROM webhook_deliveries'))[0]?.attempts, { timeout: 8000 }).toBe(1);
    expect(got).toEqual([]);
    await worker.close();
    worker = await run(tls.cert);
    await admin('UPDATE webhook_deliveries SET next_at=now()');
    await expect.poll(async () => (await admin('SELECT state FROM webhook_deliveries'))[0]?.state, { timeout: 8000 }).toBe('delivered');
    expect(got).toEqual(['/in']);
  } finally {
    secure.closeAllConnections();
    secure.close();
  }
});

it('says when an export was cut off (R-50)', async () => {
  await call('POST', '/sources', { name: 'Intake', kind: 'manual' });
  const names = async () => Promise.all(['/audit/export', '/activity/export'].map(async (path) =>
    (await fetch(app.url + base() + path, { headers: { cookie: a.owner.cookie } })).headers.get('content-disposition')));
  expect(await names()).toEqual(['attachment; filename="audit.csv"', 'attachment; filename="activity.csv"']);
  await admin("INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id) SELECT gen_random_uuid(), $1, NULL, 'source.created', 'signal_source', 'x' FROM generate_series(1, 10000)", [a.workspaceId]);
  expect(await names()).toEqual(['attachment; filename="audit-newest-10000-only.csv"', 'attachment; filename="activity-newest-5000-only.csv"']);
}, 60_000);

it('shows a fetch that stalled as failed, as the source screen does (R-41)', async () => {
  const job = (status: string, minutes: number) => admin("INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, status, updated_at) VALUES (gen_random_uuid(), $1, 'ted.fetch', gen_random_uuid(), $2, $3, now() - $4::int * interval '1 minute') RETURNING id", [a.workspaceId, a.userId, status, minutes]);
  const [stalled] = await job('running', 11);
  const [fresh] = await job('queued', 1);
  const feed = (await call('GET', '/activity?type=source.fetch')).body.items as { id: string; status: string }[];
  expect(Object.fromEntries(feed.map((item) => [item.id, item.status]))).toEqual({ [stalled!.id]: 'failed', [fresh!.id]: 'queued' });
});

it('keeps another workspace out of the endpoints and their events', async () => {
  await call('POST', '/webhook-endpoints', { url: 'https://hooks.example.test/in' });
  expect((await b.owner.request('GET', base(b) + '/webhook-endpoints')).body.items).toEqual([]);
  expect((await b.owner.request('GET', base() + '/webhook-endpoints')).status).toBe(404);
  const source = (await b.owner.request('POST', base(b) + '/sources', { name: 'B', kind: 'manual' })).body.id;
  await b.owner.request('POST', base(b) + '/signals', { sourceId: source, title: 'DEMO', url: 'https://example.test/b' });
  expect(await admin('SELECT id FROM webhook_deliveries')).toEqual([]);
});

it('describes every registered route, without one that does not exist', async () => {
  expect((await fetch(app.url + '/api/v1/openapi.json')).status).toBe(401);
  const doc = (await a.owner.request('GET', '/api/v1/openapi.json')).body;
  expect(doc.openapi).toBe('3.1.0');
  for (const [path, method] of [
    ['/api/v1/workspaces/{id}/inbox', 'get'], ['/api/v1/workspaces/{id}/conversations/{conversation}/send', 'post'],
    ['/api/v1/workspaces/{id}/analytics', 'get'], ['/api/v1/workspaces/{id}/audit', 'get'], ['/api/v1/unsubscribe/{token}', 'post'],
    ['/api/v1/workspaces/{id}/webhooks/signals/{sourceId}', 'post'],
  ]) expect(doc.paths[path!]?.[method!], `${method} ${path}`).toBeDefined();
  expect(doc.paths['/api/v1/unsubscribe/{token}'].post.security).toEqual([]);
  // A described GET without parameters answers as a route does, not as an unknown path.
  for (const [path, item] of Object.entries<Record<string, unknown>>(doc.paths)) {
    if (!('get' in item) || path.includes('{') || path.startsWith('/health')) continue;
    expect((await a.owner.request('GET', path)).status, path).not.toBe(404);
  }
});
