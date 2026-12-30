import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorker } from '@osp/worker';
import { loadCredentialPublicKey, sealCredential } from '@osp/shared/credential-envelope';
import { CREDENTIAL_KEYS, urls, valkeyUrl } from './env.js';
import { Client, addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

const API_KEY = 'synthetic-'.padEnd(40, 'x');
const INPUT = { task: 'syntheticTest', instructions: 'Connection test', evidence: [] };
const OUTPUT = { status: 'ok', echo: 'synthetic' };

let app: App;
let a: Tenant;
let b: Tenant;
let worker: Awaited<ReturnType<typeof startWorker>>;
let server: Server;
let endpoints: string;
let directory: string;
let requests: Array<{ authorization: string | undefined; body: string }>;
let respond: (request: IncomingMessage, response: ServerResponse) => void;

const answer = (content: unknown, usage: unknown = { prompt_tokens: 11, completion_tokens: 7 }) =>
  (_request: IncomingMessage, response: ServerResponse) =>
    response
      .writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req_synthetic_1' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content) } }], usage }));

const start = () =>
  startWorker({
    databaseUrl: urls.worker,
    valkeyUrl,
    queueName: `jobs-${crypto.randomUUID()}`,
    aiQueueName: `ai-${crypto.randomUUID()}`,
    pollMs: 30,
    heartbeatMs: 50,
    purgeMs: 3_600_000,
    credentialPrivateKey: CREDENTIAL_KEYS.privateKey,
    endpointsFile: endpoints,
  });

beforeAll(async () => {
  app = await startApp();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ authorization: request.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
      respond(request, response);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  directory = await mkdtemp(join(tmpdir(), 'osp-ai-'));
  endpoints = join(directory, 'endpoints.json');
  await writeFile(endpoints, JSON.stringify({ endpoints: { fake: { kind: 'openai_compatible', url: `http://127.0.0.1:${port}/v1`, location: 'local' }, far: { kind: 'openai_compatible', url: 'https://provider.invalid/v1', location: 'remote' } } }));
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  requests = [];
  respond = answer(OUTPUT);
});
afterEach(async () => {
  server.closeAllConnections();
  await worker?.queue.obliterate({ force: true });
  await worker?.aiQueue.obliterate({ force: true });
  await worker?.close();
  worker = undefined!;
});
afterAll(async () => {
  server.close();
  await rm(directory, { recursive: true, force: true });
  await app.close();
});

/** Providers cannot be enabled through the API before SF-09, so tests arrange one directly. */
async function configure(tenant: Tenant = a, { key = true } = {}) {
  const providerId = crypto.randomUUID();
  await admin(
    "INSERT INTO ai_providers (id, workspace_id, kind, display_name, endpoint_name, enabled, credential_version) VALUES ($1, $2, 'openai_compatible', 'Fake', 'fake', true, $3)",
    [providerId, tenant.workspaceId, key ? 1 : 0],
  );
  if (key) {
    const id = crypto.randomUUID();
    const sealed = sealCredential(loadCredentialPublicKey(CREDENTIAL_KEYS.publicKey), { workspaceId: tenant.workspaceId, providerId, credentialId: id, version: 1 }, API_KEY);
    await admin(
      'INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version) VALUES ($1, $2, $3, $4, $5, $6, $7, 1)',
      [id, tenant.workspaceId, providerId, Buffer.from(sealed.ciphertext), Buffer.from(sealed.wrappedKey), sealed.keyId, sealed.algorithm],
    );
  }
  await admin("INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ($1, 'syntheticTest', $2, 'synthetic-model')", [tenant.workspaceId, providerId]);
  return providerId;
}

const settings = (values: string, tenant: Tenant = a) =>
  admin('INSERT INTO ai_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [tenant.workspaceId]).then(() =>
    admin(`UPDATE ai_settings SET ${values} WHERE workspace_id = $1`, [tenant.workspaceId]),
  );

const enqueue = (tenant: Tenant = a, input: unknown = INPUT, key: string = crypto.randomUUID(), client: Client = tenant.owner) =>
  app.aiTasks.enqueue(actorOf.get(client)!, tenant.workspaceId, key, input);

const actorOf = new Map<Client, { id: string; sessionId: string; email: string; name: string }>();
async function actor(client: Client, userId: string) {
  const [session] = await admin<{ id: string }>('SELECT id FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
  actorOf.set(client, { id: userId, sessionId: session!.id, email: '', name: '' });
}
beforeEach(async () => {
  await actor(a.owner, a.userId);
  await actor(b.owner, b.userId);
});

const path = (id: string, tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}/ai/tasks/${id}`;
const read = async (id: string, tenant: Tenant = a) => (await tenant.owner.request('GET', path(id, tenant))).body;

async function until<T>(fn: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = await fn();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition not reached');
}
const finished = (id: string, tenant: Tenant = a) => until(() => read(id, tenant), (task) => !['queued', 'running'].includes(task.state));
const row = async (id: string) => (await admin('SELECT * FROM ai_tasks WHERE id = $1', [id]))[0]!;
const payloads = async (id: string) => (await admin<{ kind: string }>('SELECT kind FROM ai_task_payloads WHERE task_id = $1 ORDER BY kind', [id])).map((p) => p.kind);

describe('executing a task', () => {
  it('runs a task on its override, else on the workspace default, and never falls back', async () => {
    const own = await configure(a, { key: false });
    await admin('DELETE FROM ai_task_routes');
    const other = await configure(a, { key: false });
    await admin('DELETE FROM ai_task_routes');
    await expect(enqueue()).rejects.toMatchObject({ code: 'no_route' });
    const target = async () => (await admin('SELECT provider_id, model FROM ai_tasks ORDER BY created_at DESC, id LIMIT 1'))[0];
    const route = (task: string, providerId: string, model: string) =>
      admin('INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ($1, $2, $3, $4)', [a.workspaceId, task, providerId, model]);
    await route('default', own, 'default-model');
    await enqueue();
    expect(await target()).toEqual({ provider_id: own, model: 'default-model' });
    await admin('DELETE FROM ai_tasks');
    await route('syntheticTest', other, 'override-model');
    await enqueue();
    expect(await target()).toEqual({ provider_id: other, model: 'override-model' });
    await admin('UPDATE ai_providers SET enabled = false WHERE id = $1', [other]);
    await expect(enqueue()).rejects.toMatchObject({ code: 'provider_disabled' });
  });

  it('uses the stored key, stores validated output and records reported usage', async () => {
    await configure();
    worker = await start();
    const { id } = await enqueue();
    const task = await finished(id);
    expect(task).toMatchObject({
      state: 'succeeded', error: null, providerKind: 'openai_compatible', model: 'synthetic-model', output: OUTPUT, requestId: 'req_synthetic_1',
      usage: { label: 'reported', inputTokens: 11, outputTokens: 7, cost: null },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.authorization).toBe(`Bearer ${API_KEY}`);
    expect(await admin('SELECT provider_kind, model, tasks, input_tokens, output_tokens, estimated_tokens FROM ai_usage_daily')).toEqual([
      { provider_kind: 'openai_compatible', model: 'synthetic-model', tasks: 1, input_tokens: '11', output_tokens: '7', estimated_tokens: '0' },
    ]);
    expect(JSON.stringify([task, await row(id)])).not.toContain(API_KEY);
  });

  it('labels usage estimated when the provider reports none or nonsense', async () => {
    await configure(a, { key: false });
    respond = answer(OUTPUT, { prompt_tokens: -5, completion_tokens: 'many' });
    worker = await start();
    const task = await finished((await enqueue()).id);
    expect(task.usage.label).toBe('estimated');
    expect(task.usage.inputTokens).toBeGreaterThan(0);
    expect(task.usage.outputTokens).toBeGreaterThan(0);
    const [day] = await admin<{ estimated_tokens: string }>('SELECT estimated_tokens FROM ai_usage_daily');
    expect(Number(day!.estimated_tokens)).toBe(task.usage.inputTokens + task.usage.outputTokens);
  });

  it('stores no output that does not pass the task schema', async () => {
    await configure(a, { key: false });
    respond = answer({ status: 'ok', echo: 'x', extra: true });
    worker = await start();
    const { id } = await enqueue();
    expect(await finished(id)).toMatchObject({ state: 'failed', error: 'invalid_schema', output: null, usage: { label: 'estimated' } });
    expect(await payloads(id)).toEqual(['input']);
  });

  it('handles text the database cannot store: refused as input, a failed task as output', async () => {
    await configure(a, { key: false });
    await expect(enqueue(a, { ...INPUT, instructions: 'a\u0000b' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(enqueue(a, { ...INPUT, evidence: [{ id: 'e1', text: 'a\u0000' }] })).rejects.toMatchObject({ code: 'validation_failed' });
    respond = answer({ status: 'ok', echo: 'a\u0000b' });
    worker = await start();
    const { id } = await enqueue();
    expect(await finished(id)).toMatchObject({ state: 'failed', error: 'invalid_response', output: null, usage: { label: 'reported' } });
  });

  it('removes recognised key formats from stored input and output', async () => {
    await configure(a, { key: false });
    const secret = `sk-${'A1b2'.repeat(10)}`;
    respond = answer({ status: 'ok', echo: `seen ${secret}` });
    worker = await start();
    const { id } = await enqueue(a, { ...INPUT, instructions: `Use ${secret}` });
    const task = await finished(id);
    expect(task.output.echo).toBe('seen [redacted]');
    expect(requests[0]!.body).not.toContain(secret);
    expect(JSON.stringify(await admin('SELECT content FROM ai_task_payloads'))).not.toContain(secret);
  });

  it('accepts only the task structure', async () => {
    await configure();
    for (const input of [{ ...INPUT, apiKey: 'x' }, { ...INPUT, task: 'sendEmail' }, { ...INPUT, instructions: '' }]) {
      await expect(enqueue(a, input)).rejects.toMatchObject({ code: 'validation_failed' });
    }
  });

  it('runs a task once for one idempotency key and refuses the key for other content', async () => {
    await configure();
    const key = crypto.randomUUID();
    const first = await enqueue(a, INPUT, key);
    expect(await enqueue(a, INPUT, key)).toMatchObject({ id: first.id });
    await expect(enqueue(a, { ...INPUT, instructions: 'other' }, key)).rejects.toMatchObject({ code: 'idempotency_conflict' });
    worker = await start();
    await finished(first.id);
    expect(requests).toHaveLength(1);
  });

  it('needs a route to an enabled provider and never picks another', async () => {
    await expect(enqueue()).rejects.toMatchObject({ code: 'no_route' });
    await configure();
    await admin('UPDATE ai_providers SET enabled = false');
    await expect(enqueue()).rejects.toMatchObject({ code: 'provider_disabled' });
  });

  it('contacts no remote provider while the workspace is local only', async () => {
    const providerId = await configure();
    await admin("UPDATE ai_providers SET kind = 'openai', endpoint_name = NULL WHERE id = $1", [providerId]);
    worker = await start();
    expect(await finished((await enqueue()).id)).toMatchObject({ state: 'failed', error: 'blocked_destination', usage: { label: null } });
    expect(requests).toHaveLength(0);
  });
});

/** Records every command any client sends to Valkey, so every queue message is in it. */
async function monitorValkey() {
  const url = new URL(valkeyUrl);
  const socket = connect(Number(url.port || 6379), url.hostname);
  let seen = '';
  socket.setEncoding('utf8').on('data', (chunk) => (seen += chunk));
  const password = decodeURIComponent(url.password);
  socket.write(`${password ? `AUTH ${password}\r\n` : ''}MONITOR\r\n`);
  await until(async () => seen, (text) => text.includes('+OK'));
  return { seen: () => seen, close: () => socket.destroy() };
}

describe('credential leakage', () => {
  it('writes the key to no worker log and no queue message, on success or on a provider that echoes it', async () => {
    const written: string[] = [];
    const record = (...values: unknown[]) => void written.push(values.map((value) => inspect(value, { depth: 8 })).join(' '));
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(record));
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream);
      spies.push(vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: never[]) => {
        written.push(String(chunk));
        return write(chunk as string, ...rest);
      }) as typeof stream.write) as never);
    }
    const queue = await monitorValkey();
    try {
      await configure();
      worker = await start();
      const good = (await enqueue()).id;
      expect(await finished(good)).toMatchObject({ state: 'succeeded' });
      respond = (_request, response) =>
        response.writeHead(500, { 'content-type': 'application/json', 'x-request-id': API_KEY }).end(JSON.stringify({ error: `bad key ${API_KEY}` }));
      const echoed = (await enqueue()).id;
      expect(await finished(echoed)).toMatchObject({ state: 'failed', error: 'invalid_response', requestId: null });
      await until(async () => written.join('\n') + queue.seen(), (text) => text.includes(`AI task ${echoed}:`) && text.includes(echoed));

      expect(requests.map((request) => request.authorization)).toEqual([`Bearer ${API_KEY}`, `Bearer ${API_KEY}`]);
      // Both captures saw these tasks, so an absent key means something.
      expect(written.join('\n')).toContain(`AI task ${good}: succeeded`);
      expect(queue.seen()).toContain(good);
      for (const [name, text] of [['logs', written.join('\n')], ['queue', queue.seen()]]) {
        expect(text, name).not.toContain(API_KEY);
        expect(text, name).not.toContain(Buffer.from(API_KEY).toString('base64'));
        expect(text, name).not.toContain(INPUT.instructions);
      }
      const stored = await admin('SELECT row_to_json(t)::text AS row FROM ai_tasks t UNION ALL SELECT row_to_json(l)::text FROM audit_logs l');
      expect(JSON.stringify(stored)).not.toContain(API_KEY);
    } finally {
      queue.close();
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

describe('a task executed by something other than an API adapter (ADR-030, P02A checkpoint)', () => {
  const asWorker = async (sql: string, values: unknown[]) => {
    const client = new pg.Client({ connectionString: urls.worker });
    await client.connect();
    try {
      return (await client.query(sql, values)).rows[0];
    } finally {
      await client.end();
    }
  };
  const claim = async (id: string) =>
    (await asWorker('SELECT ai_worker_claim($1, $2, 60000) AS claim', [id, a.workspaceId])).claim as { leaseToken: string };
  const beat = async (id: string, lease: string) => (await asWorker('SELECT ai_heartbeat($1, $2, 60000) AS alive', [id, lease])).alive as boolean;
  const finish = (id: string, lease: string, output: unknown) =>
    asWorker('SELECT ai_finish_task($1, $2, NULL, $3::jsonb, NULL, NULL, NULL, NULL, 1)', [id, lease, JSON.stringify(output)]);

  it('can be leased, kept alive and finished with unknown usage, and can be cancelled', async () => {
    await configure(a, { key: false });
    const done = (await enqueue()).id;
    const { leaseToken } = await claim(done);
    expect(await beat(done, leaseToken)).toBe(true);
    await finish(done, leaseToken, OUTPUT);
    expect(await read(done)).toMatchObject({ state: 'succeeded', output: OUTPUT, usage: { label: null, inputTokens: null, outputTokens: null, cost: null } });

    const stopped = (await enqueue()).id;
    const second = await claim(stopped);
    expect((await a.owner.request('POST', `${path(stopped)}/cancel`)).status).toBeLessThan(300);
    expect(await beat(stopped, second.leaseToken)).toBe(false);
    await finish(stopped, second.leaseToken, OUTPUT);
    expect(await read(stopped)).toMatchObject({ state: 'cancelled', output: null });
  });
});

describe('authorization at execution', () => {
  it('fails a queued task whose key was revoked, without reading it', async () => {
    const providerId = await configure();
    const { id } = await enqueue();
    const revoked = await a.owner.request('DELETE', `/api/v1/workspaces/${a.workspaceId}/providers/${providerId}/credential?version=1`);
    expect(revoked.status).toBe(204);
    worker = await start();
    expect(await finished(id)).toMatchObject({ state: 'failed', error: 'credential_revoked' });
    expect(requests).toHaveLength(0);
  });

  it('fails a queued task whose provider was disabled or whose creator lost the role', async () => {
    await configure();
    const disabled = (await enqueue()).id;
    await admin('UPDATE ai_providers SET enabled = false');
    worker = await start();
    expect(await finished(disabled)).toMatchObject({ error: 'provider_unavailable' });
    await admin('UPDATE ai_providers SET enabled = true');
    await worker.close();

    const ad = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
    await actor(ad.client, ad.userId);
    const { id } = await enqueue(a, INPUT, crypto.randomUUID(), ad.client);
    await a.owner.request('PATCH', `/api/v1/workspaces/${a.workspaceId}/members/${ad.userId}`, { role: 'member' });
    await admin("UPDATE memberships SET role = 'member' WHERE user_id = $1", [ad.userId]);
    worker = await start();
    expect(await finished(id)).toMatchObject({ error: 'not_authorized' });
    expect(requests).toHaveLength(0);
  });

  it('gives the worker no table access, only the execution functions', async () => {
    await configure();
    const { id } = await enqueue();
    for (const table of ['ai_tasks', 'ai_task_payloads', 'ai_usage_daily', 'ai_credentials']) {
      const [privilege] = await admin("SELECT has_table_privilege('osp_worker', $1, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS t", [table]);
      expect(privilege, table).toEqual({ t: false });
    }
    const connect = async (url: string, level: string) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      await client.query(`BEGIN ISOLATION LEVEL ${level}`);
      return client;
    };
    const claim = 'SELECT ai_worker_claim($1, $2, 60000) AS claim';
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      const client = await connect(urls.worker, level);
      await expect(client.query(claim, [id, a.workspaceId]), level).rejects.toMatchObject({ code: '25001' });
      await client.end();
    }
    const appClient = await connect(urls.app, 'READ COMMITTED');
    await expect(appClient.query(claim, [id, a.workspaceId])).rejects.toMatchObject({ code: '42501' });
    await appClient.end();

    const client = await connect(urls.worker, 'READ COMMITTED');
    expect((await client.query(claim, [id, b.workspaceId])).rows).toEqual([{ claim: null }]);
    expect((await client.query(claim, [id, a.workspaceId])).rows[0]!.claim).toMatchObject({ task: 'syntheticTest' });
    expect((await client.query(claim, [id, a.workspaceId])).rows).toEqual([{ claim: null }]);
    await client.query('ROLLBACK');
    await client.end();
  });

  // R-19: the input and the sealed key come out only of a claim that has committed, so each release leaves the task
  // claimed, and a claim cannot be read, rolled back and repeated.
  it('gives a claimed task’s input and sealed key only after the claim has committed', async () => {
    await configure();
    const { id } = await enqueue();
    const client = new pg.Client({ connectionString: urls.worker });
    await client.connect();
    const claimIt = async () => (await client.query('SELECT ai_worker_claim($1, $2, 60000) AS claim', [id, a.workspaceId])).rows[0]!.claim;
    const material = async (lease: string) => (await client.query('SELECT ai_task_material($1, $2) AS material', [id, lease])).rows[0]!.material;
    try {
      await client.query('BEGIN');
      const undone = await claimIt();
      expect(undone).not.toHaveProperty('input');
      expect(undone).not.toHaveProperty('credential');
      expect(await material(undone.leaseToken)).toBeNull();
      await client.query('SAVEPOINT inner_one');
      expect(await material(undone.leaseToken)).toBeNull();
      await client.query('ROLLBACK');
      expect(await material(undone.leaseToken)).toBeNull();
      expect(await row(id)).toMatchObject({ state: 'queued' });

      const claim = await claimIt();
      expect(await material(crypto.randomUUID())).toBeNull();
      expect(await material(claim.leaseToken)).toMatchObject({ input: expect.anything(), credential: { ciphertext: expect.any(String) } });
      expect(await claimIt()).toBeNull();
      expect(await row(id)).toMatchObject({ state: 'running' });
    } finally {
      await client.end();
    }
  });

  it('gives nothing for a claim whose key has been revoked since', async () => {
    const providerId = await configure();
    const { id } = await enqueue();
    const client = new pg.Client({ connectionString: urls.worker });
    await client.connect();
    try {
      const { claim } = (await client.query('SELECT ai_worker_claim($1, $2, 60000) AS claim', [id, a.workspaceId])).rows[0]!;
      expect((await a.owner.request('DELETE', `/api/v1/workspaces/${a.workspaceId}/providers/${providerId}/credential?version=1`)).status).toBe(204);
      expect((await client.query('SELECT ai_task_material($1, $2) AS material', [id, claim.leaseToken])).rows).toEqual([{ material: null }]);
    } finally {
      await client.end();
    }
  });

  it('keeps the old claim, which returned everything at once, from the worker', async () => {
    const [grant] = await admin("SELECT has_function_privilege('osp_worker', 'ai_claim_task(uuid,uuid,integer)', 'EXECUTE') AS t");
    expect(grant).toEqual({ t: false });
  });

  it('sends no stored key to a remote destination while real credentials are prohibited', async () => {
    const providerId = await configure();
    await admin("UPDATE ai_providers SET endpoint_name = 'far' WHERE id = $1", [providerId]);
    await settings('local_only = false');
    worker = await start();
    expect(await finished((await enqueue()).id)).toMatchObject({ state: 'failed', error: 'real_credentials_prohibited', usage: { label: null } });
  });

  it('serializes a claim with a revocation through the workspace lock', async () => {
    const providerId = await configure();
    const { id } = await enqueue();
    const holder = new pg.Client({ connectionString: urls.admin });
    const claimer = new pg.Client({ connectionString: urls.worker });
    await holder.connect();
    await claimer.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await holder.query('DELETE FROM ai_credentials WHERE provider_id = $1', [providerId]);
      await holder.query('UPDATE ai_providers SET enabled = false, credential_version = 2 WHERE id = $1', [providerId]);
      let settled = false;
      const claim = claimer.query('SELECT ai_worker_claim($1, $2, 60000) AS claim', [id, a.workspaceId]).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      await holder.query('COMMIT');
      expect((await claim).rows).toEqual([{ claim: null }]);
      expect(await row(id)).toMatchObject({ state: 'failed', error_code: 'credential_revoked' });
    } finally {
      await holder.end();
      await claimer.end();
    }
  });

  it('lets only Owners and Admins create, read, cancel or delete, within their workspace', async () => {
    await configure();
    const { id } = await enqueue();
    const member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
    await actor(member.client, member.userId);
    await expect(enqueue(a, INPUT, crypto.randomUUID(), member.client)).rejects.toMatchObject({ code: 'forbidden' });
    for (const [method, suffix] of [['GET', ''], ['POST', '/cancel'], ['POST', '/output'], ['DELETE', '/content']] as const) {
      expect((await member.client.request(method, `${path(id)}${suffix}`)).status, `member ${method}${suffix}`).toBe(403);
      expect((await b.owner.request(method, `${path(id)}${suffix}`)).status, `other ${method}${suffix}`).toBe(404);
      expect((await b.owner.request(method, `${path(id, b)}${suffix}`)).status, `foreign id ${method}${suffix}`).toBe(404);
    }
    await expect(app.aiTasks.enqueue(actorOf.get(b.owner)!, a.workspaceId, crypto.randomUUID(), INPUT)).rejects.toThrow();
    expect(await row(id)).toMatchObject({ state: 'queued', cancel_requested: false, content_deleted: false });
  });

  it('keeps task rows from Members and other tenants in the database, and outputs from the API writer', async () => {
    await configure();
    const { id } = await enqueue();
    const member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
    const attempt = async (userId: string, workspaceId: string, sql: string) => {
      const client = new pg.Client({ connectionString: urls.app });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [workspaceId, userId]);
        return (await client.query(sql)).rowCount;
      } finally {
        await client.end();
      }
    };
    for (const table of ['ai_tasks', 'ai_task_payloads', 'ai_usage_daily']) {
      expect(await attempt(member.userId, a.workspaceId, `SELECT * FROM ${table}`), table).toBe(0);
      expect(await attempt(b.userId, b.workspaceId, `SELECT * FROM ${table}`), table).toBe(0);
    }
    await expect(attempt(a.userId, a.workspaceId, `INSERT INTO ai_task_payloads (task_id, workspace_id, kind, content) VALUES ('${id}', '${a.workspaceId}', 'output', '{}')`))
      .rejects.toMatchObject({ code: '42501' });
    await expect(attempt(a.userId, a.workspaceId, "UPDATE ai_tasks SET state = 'succeeded'")).rejects.toMatchObject({ code: '42501' });
    for (const sql of ['DELETE FROM ai_usage_daily', 'DELETE FROM ai_tasks', "SELECT ai_purge_expired(10)"]) {
      await expect(attempt(a.userId, a.workspaceId, sql), sql).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('reads tasks under the workspace lock (G13)', async () => {
    await configure();
    const { id } = await enqueue();
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      const ad = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await holder.query('DELETE FROM memberships WHERE user_id = $1', [ad.userId]);
      let settled = false;
      const response = ad.client.request('GET', path(id)).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      await holder.query('COMMIT');
      expect((await response).status).toBe(404);
    } finally {
      await holder.end();
    }
  });
});

describe('cancel, leases and limits', () => {
  it('cancels a queued task before any call', async () => {
    await configure();
    const { id } = await enqueue();
    expect((await a.owner.request('POST', `${path(id)}/cancel`)).body).toMatchObject({ state: 'cancelled' });
    worker = await start();
    await until(() => admin('SELECT 1 FROM ai_task_outbox'), (rows) => rows.length === 0);
    expect(requests).toHaveLength(0);
  });

  it('aborts the provider request of a running task and stores no output', async () => {
    await configure();
    let closed = false;
    respond = (_request, response) => response.on('close', () => (closed = true));
    worker = await start();
    const { id } = await enqueue();
    await until(async () => requests.length, (n) => n === 1);
    expect((await a.owner.request('POST', `${path(id)}/cancel`)).body).toMatchObject({ state: 'running', cancelRequested: true });
    expect(await finished(id)).toMatchObject({ state: 'cancelled', output: null });
    await until(async () => closed, Boolean);
  });

  it('stores nothing for content deleted while the task runs', async () => {
    await configure();
    let release = () => {};
    respond = (request, response) => (release = () => answer(OUTPUT)(request, response));
    worker = await start();
    const { id } = await enqueue();
    await until(async () => requests.length, (n) => n === 1);
    expect((await a.owner.request('DELETE', `${path(id)}/content`)).status).toBe(204);
    release();
    expect(await finished(id)).toMatchObject({ state: 'cancelled', output: null });
    expect(await payloads(id)).toEqual([]);
  });

  it('runs no more than the concurrency limit at once, then the rest', async () => {
    await configure();
    await settings('concurrency = 1');
    const open: Array<() => void> = [];
    respond = (request, response) => open.push(() => answer(OUTPUT)(request, response));
    worker = await start();
    const ids = [(await enqueue()).id, (await enqueue()).id];
    await until(async () => open.length, (n) => n === 1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(requests).toHaveLength(1);
    open[0]!();
    await until(async () => open.length, (n) => n === 2);
    open[1]!();
    for (const id of ids) expect(await finished(id)).toMatchObject({ state: 'succeeded' });
  });

  it('refuses the request over the daily limit, including concurrent requests', async () => {
    await configure();
    await settings('daily_requests = 1');
    const results = await Promise.allSettled([enqueue(), enqueue()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'limit_reached' } });
  });

  it('makes no call once the daily token limit is used', async () => {
    await configure();
    await settings('daily_tokens = 18');
    worker = await start();
    expect(await finished((await enqueue()).id)).toMatchObject({ state: 'succeeded' });
    expect(await finished((await enqueue()).id)).toMatchObject({ state: 'failed', error: 'limit_reached' });
    expect(requests).toHaveLength(1);
  });

  it('fails a task whose lease lapsed, without calling the provider again', async () => {
    await configure();
    const { id } = await enqueue();
    await admin("UPDATE ai_tasks SET state = 'running', lease_token = gen_random_uuid(), lease_until = now() - interval '1 second', started_at = now() WHERE id = $1", [id]);
    worker = await start();
    // The expiry run skips a workspace that is locked, as by the claim of this task's queue entry, so ask again.
    const task = await until(async () => (await worker.purge(), read(id)), (current) => current.state !== 'running');
    expect(task).toMatchObject({ state: 'failed', error: 'lease_expired', usage: { label: 'estimated' } });
    expect(requests).toHaveLength(0);
  });
});

describe('retention', () => {
  const age = (id: string, days: number) =>
    admin("UPDATE ai_tasks SET created_at = now() - make_interval(days => $2), completed_at = now() - make_interval(days => $2) WHERE id = $1", [id, days]);

  it('removes content and metadata when each period has passed, applying a shortened period', async () => {
    await configure();
    worker = await start();
    const { id } = await enqueue();
    await finished(id);
    await age(id, 3);
    await worker.purge();
    expect(await payloads(id)).toEqual(['input', 'output']);
    await settings('output_retention_days = 2');
    expect((await read(id)).output).toBeNull();
    await worker.purge();
    expect(await payloads(id)).toEqual(['input']);
    await age(id, 8);
    await worker.purge();
    expect(await payloads(id)).toEqual([]);
    expect(await row(id)).toBeTruthy();
    await age(id, 31);
    expect((await a.owner.request('GET', path(id))).status).toBe(404);
    await worker.purge();
    expect(await admin('SELECT 1 FROM ai_tasks')).toEqual([]);
    expect(await admin('SELECT tasks FROM ai_usage_daily')).toEqual([{ tasks: 1 }]);
    await admin('UPDATE ai_usage_daily SET day = current_date - 91');
    await worker.purge();
    expect(await admin('SELECT 1 FROM ai_usage_daily')).toEqual([]);
  });

  it('expires a task that never ran', async () => {
    await configure();
    const { id } = await enqueue();
    await admin("UPDATE ai_tasks SET created_at = now() - interval '8 days' WHERE id = $1", [id]);
    worker = await start();
    await worker.purge();
    await until(() => row(id), (task) => task.state !== 'queued');
    expect(await payloads(id)).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('keeps no history when the workspace asks: input goes at completion, output when it is taken', async () => {
    await configure();
    await settings('no_history = true');
    worker = await start();
    const { id } = await enqueue();
    expect(await finished(id)).toMatchObject({ state: 'succeeded', output: null, noHistory: true });
    expect(await payloads(id)).toEqual(['output']);
    expect((await a.owner.request('POST', `${path(id)}/output`)).body).toEqual({ output: OUTPUT });
    expect(await payloads(id)).toEqual([]);
    expect((await a.owner.request('POST', `${path(id)}/output`)).status).toBe(404);
  });

  it('removes content at once when asked and keeps the metadata', async () => {
    await configure();
    worker = await start();
    const { id } = await enqueue();
    await finished(id);
    expect((await a.owner.request('DELETE', `${path(id)}/content`)).status).toBe(204);
    expect(await payloads(id)).toEqual([]);
    expect(await read(id)).toMatchObject({ state: 'succeeded', output: null });
  });

  it('removes everything with the workspace', async () => {
    await configure();
    worker = await start();
    await finished((await enqueue()).id);
    await admin('DELETE FROM workspaces WHERE id = $1', [a.workspaceId]);
    for (const table of ['ai_tasks', 'ai_task_payloads', 'ai_usage_daily', 'ai_task_outbox']) {
      expect(await admin(`SELECT 1 FROM ${table}`), table).toEqual([]);
    }
  });
});
