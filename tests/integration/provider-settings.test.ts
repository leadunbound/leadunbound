import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// The built package the API and worker load, so the declaration can be changed under them.
import { ADAPTER_CAPABILITIES } from '../../packages/ai-gateway/dist/index.js';
import { startWorker } from '@osp/worker';
import { CREDENTIAL_KEYS, urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

const API_KEY = 'synthetic-'.padEnd(40, 'x');

let app: App;
let a: Tenant;
let b: Tenant;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
let server: Server;
let directory: string;
let endpoints: string;
let requests: string[];
let cloudDisabled: unknown;
let chatStatus: number;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      requests.push(`${request.method} ${request.url}`);
      const send = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const content = JSON.stringify({ status: 'ok', echo: 'synthetic' });
      if (request.url === '/api/status') return cloudDisabled === undefined ? send(404, {}) : send(200, { cloud: { disabled: cloudDisabled } });
      if (request.url === '/api/chat') return send(chatStatus, { done: true, message: { role: 'assistant', content }, prompt_eval_count: 3, eval_count: 2 });
      return send(chatStatus, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  directory = await mkdtemp(join(tmpdir(), 'osp-settings-'));
  endpoints = join(directory, 'endpoints.json');
  await writeFile(endpoints, JSON.stringify({ endpoints: {
    fake: { kind: 'openai_compatible', url: `http://127.0.0.1:${port}/v1`, location: 'local' },
    far: { kind: 'openai_compatible', url: 'https://provider.invalid/v1', location: 'remote' },
    ollama: { kind: 'ollama', url: `http://127.0.0.1:${port}`, location: 'local' },
  } }));
  app = await startApp(false, [], CREDENTIAL_KEYS.publicKey, endpoints);
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  requests = [];
  cloudDisabled = true;
  chatStatus = 200;
});
afterEach(async () => {
  await worker?.queue.obliterate({ force: true });
  await worker?.aiQueue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await rm(directory, { recursive: true, force: true });
  await app.close();
});

const start = async () => (worker = await startWorker({
  databaseUrl: urls.worker, valkeyUrl, queueName: `jobs-${crypto.randomUUID()}`, aiQueueName: `ai-${crypto.randomUUID()}`,
  pollMs: 30, heartbeatMs: 50, purgeMs: 3_600_000, credentialPrivateKey: CREDENTIAL_KEYS.privateKey, endpointsFile: endpoints,
}));

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => a.owner.request(method, `${base()}${path}`, body, headers);
const idempotent = () => ({ 'idempotency-key': crypto.randomUUID() });

async function create(kind = 'openai_compatible', endpointName: string | null = 'fake') {
  const response = await call('POST', '/providers', { kind, displayName: `${kind} provider`, endpointName: endpointName ?? undefined }, idempotent());
  expect(response.status).toBe(201);
  return response.body.id as string;
}
const find = async (id: string) => (await call('GET', '/providers')).body.items.find((item: { id: string }) => item.id === id);
const patch = (id: string, body: unknown) => call('PATCH', `/providers/${id}`, body);
const enable = async (id: string, destination = 'local') => {
  expect((await patch(id, { acknowledgeDestination: destination })).status).toBe(200);
  return patch(id, { enabled: true });
};
async function ready(kind = 'openai_compatible', endpointName = 'fake') {
  const id = await create(kind, endpointName);
  expect((await enable(id)).status).toBe(200);
  return id;
}
async function testRun(id: string) {
  const started = await call('POST', `/providers/${id}/test`, { model: 'synthetic-model' }, idempotent());
  expect(started.status).toBe(202);
  for (let i = 0; i < 200; i += 1) {
    const task = (await call('GET', `/ai/tasks/${started.body.id}`)).body;
    if (!['queued', 'running'].includes(task.state)) return task;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('test task did not finish');
}
const audited = async () => (await admin<{ action: string }>("SELECT action FROM audit_logs WHERE action LIKE 'ai\\_%' ORDER BY created_at, id")).map((r) => r.action);

describe('listing and changing providers', () => {
  it('shows status, destination location and the approved endpoints, and never a key', async () => {
    const id = await create();
    await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
    const list = await call('GET', '/providers');
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([expect.objectContaining({
      id, kind: 'openai_compatible', displayName: 'openai_compatible provider', endpointName: 'fake', enabled: false, version: 1,
      destination: { location: 'local', acknowledged: false }, key: { lastFour: 'xxxx', createdAt: expect.any(String) },
      status: 'untested', failure: null, lastTestAt: null, lastTestId: null, blockedBy: null, validatedLiveAt: null,
    })]);
    expect(list.body.endpoints).toContainEqual({ name: 'ollama', kind: 'ollama', location: 'local' });
    const text = JSON.stringify(list.body);
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain('127.0.0.1');
  });

  it('takes only an approved endpoint of the same kind, and none for a vendor', async () => {
    for (const [kind, endpointName] of [['ollama', 'fake'], ['openai_compatible', 'absent'], ['openai', 'fake']]) {
      expect((await call('POST', '/providers', { kind, displayName: 'x', endpointName }, idempotent())).status, `${kind} ${endpointName}`).toBe(422);
    }
    expect((await find(await create('openai_compatible', null))).status).toBe('not_configured');
    expect((await find(await create('openai', null))).status).toBe('not_configured');
  });

  it('renames, and changing the endpoint disables, resets the acknowledgement and needs the key revoked first', async () => {
    const id = await ready();
    expect((await patch(id, { displayName: 'Renamed' })).body).toMatchObject({ displayName: 'Renamed', enabled: true });
    expect((await patch(id, { endpointName: 'far' })).body).toMatchObject({ endpointName: 'far', enabled: false, destination: { location: 'remote', acknowledged: false } });
    await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
    expect((await patch(id, { endpointName: 'fake' })).body.error.code).toBe('key_stored');
    expect(await audited()).toEqual(expect.arrayContaining(['ai_provider.enabled', 'ai_provider.disabled', 'ai_provider.updated']));
  });

  it('retires a provider: key and routes go, history stays, nothing reroutes', async () => {
    const id = await ready();
    await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
    expect((await call('PUT', '/ai/routes/syntheticTest', { providerId: id, model: 'm' })).status).toBe(200);
    expect((await call('DELETE', `/providers/${id}`)).status).toBe(204);
    expect((await call('GET', '/providers')).body.items).toEqual([]);
    expect((await call('GET', '/ai/routes')).body.items).toEqual([]);
    expect(await admin('SELECT enabled, retired_at IS NOT NULL AS retired FROM ai_providers')).toEqual([{ enabled: false, retired: true }]);
    expect(await admin('SELECT 1 FROM ai_credentials')).toEqual([]);
    for (const [method, path, body] of [
      ['PATCH', `/providers/${id}`, { enabled: true }],
      ['PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 2 }],
      ['PUT', '/ai/routes/syntheticTest', { providerId: id, model: 'm' }],
      ['DELETE', `/providers/${id}`, undefined],
    ] as const) {
      expect((await call(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    await expect(admin('UPDATE ai_providers SET enabled = true')).rejects.toMatchObject({ code: '23514' });
    expect(await audited()).toContain('ai_provider.retired');
  });
});

describe('enabling', () => {
  it('needs a destination, an acknowledgement of it and a key where the provider requires one', async () => {
    const none = await create('openai_compatible', null);
    expect((await patch(none, { enabled: true })).body.error.code).toBe('not_configured');
    const id = await create();
    expect((await patch(id, { enabled: true })).body.error.code).toBe('destination_not_acknowledged');
    expect((await patch(id, { acknowledgeDestination: 'remote' })).body.error.code).toBe('destination_changed');
    const vendor = await create('openai', null);
    await patch(vendor, { acknowledgeDestination: 'remote' });
    expect((await patch(vendor, { enabled: true })).body.error.code).toBe('key_required');
    expect((await enable(id)).body).toMatchObject({ enabled: true, validatedLiveAt: null, status: 'untested' });
  });

  it('applies the gates again when an enabled provider is moved in the same request', async () => {
    const id = await ready();
    expect((await patch(id, { endpointName: 'far', enabled: true })).body.error.code).toBe('destination_not_acknowledged');
    expect(await find(id)).toMatchObject({ endpointName: 'fake', enabled: true });
    expect((await patch(id, { endpointName: 'far', acknowledgeDestination: 'remote', enabled: true })).body).toMatchObject({ endpointName: 'far', enabled: true });
  });

  it('refuses to enable a provider that would send a stored key off the network', async () => {
    for (const [kind, endpointName] of [['openai', null], ['openai_compatible', 'far']] as const) {
      const id = await create(kind, endpointName);
      await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
      expect((await enable(id, 'remote')).body.error.code, kind).toBe('real_credentials_prohibited');
    }
    expect((await admin('SELECT 1 FROM ai_providers WHERE enabled'))).toEqual([]);
  });
});

describe('testing a provider', () => {
  it('runs the synthetic test in the worker and reports connected, then failed, then untested after a key change', async () => {
    const id = await ready();
    await start();
    expect(await testRun(id)).toMatchObject({ state: 'succeeded' });
    expect(await find(id)).toMatchObject({ status: 'connected', validatedLiveAt: expect.any(String), lastTestAt: expect.any(String) });
    chatStatus = 401;
    expect(await testRun(id)).toMatchObject({ state: 'failed', error: 'auth_failed' });
    expect(await find(id)).toMatchObject({ status: 'failed', failure: 'auth_failed' });
    await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
    expect(await find(id)).toMatchObject({ status: 'untested', failure: null, validatedLiveAt: null });
  });

  it('shows why a test was refused before it started, also after a key change', async () => {
    const id = await ready();
    await call('PUT', `/providers/${id}/credential`, { apiKey: API_KEY, version: 0 });
    await admin('INSERT INTO ai_settings (workspace_id, daily_tokens) VALUES ($1, 0)', [a.workspaceId]);
    await start();
    expect(await testRun(id)).toMatchObject({ state: 'failed', error: 'limit_reached' });
    expect(await find(id)).toMatchObject({ status: 'failed', failure: 'limit_reached' });
  });

  it('refuses a disabled provider and counts against the daily limit', async () => {
    const id = await create();
    const run = () => call('POST', `/providers/${id}/test`, { model: 'm' }, idempotent());
    expect((await run()).body.error.code).toBe('provider_disabled');
    await enable(id);
    await admin('INSERT INTO ai_settings (workspace_id, daily_requests) VALUES ($1, 1)', [a.workspaceId]);
    expect((await run()).status).toBe(202);
    expect((await run()).status).toBe(429);
  });

  it('sends a local Ollama prompt only when the server reports its cloud features off (R-34)', async () => {
    const id = await ready('ollama', 'ollama');
    await start();
    for (const state of [false, 'true', undefined]) {
      cloudDisabled = state;
      requests = [];
      expect(await testRun(id), String(state)).toMatchObject({ state: 'failed', error: 'cloud_not_disabled' });
      expect(requests).toEqual(['GET /api/status']);
    }
    cloudDisabled = true;
    requests = [];
    expect(await testRun(id)).toMatchObject({ state: 'succeeded' });
    expect(requests).toEqual(['GET /api/status', 'POST /api/chat']);
  });
});

describe('the local-only setting', () => {
  it('is shown, switched by Owners and Admins with an audit entry, and applied to what runs', async () => {
    expect((await call('GET', '/providers')).body.localOnly).toBe(true);
    const id = await ready('openai_compatible', 'fake');
    expect((await patch(id, { endpointName: 'far', acknowledgeDestination: 'remote', enabled: true })).status).toBe(200);
    await start();
    expect(await testRun(id)).toMatchObject({ state: 'failed', error: 'blocked_destination' });
    expect((await call('PUT', '/ai/settings', { localOnly: false })).body).toMatchObject({ localOnly: false });
    expect((await call('GET', '/providers')).body.localOnly).toBe(false);
    expect(await testRun(id)).toMatchObject({ state: 'failed', error: 'unreachable' });
    expect((await call('PUT', '/ai/settings', { localOnly: true })).status).toBe(200);
    expect((await audited()).filter((action) => action === 'ai_settings.changed')).toHaveLength(2);
  });

  it('refuses unknown fields and values outside the approved ranges, writing nothing', async () => {
    for (const body of [
      {}, { localOnly: 'no' }, { other: 1 }, { dailyRequests: -1 }, { dailyRequests: 1.5 }, { dailyTokens: 2_147_483_648 },
      { concurrency: 0 }, { concurrency: 101 }, { inputRetentionDays: 0 }, { outputRetentionDays: 31 },
      { metadataRetentionDays: 6 }, { metadataRetentionDays: 91 }, { usageRetentionDays: 29 }, { usageRetentionDays: 366 },
      // Metadata may not be kept for less time than the content it describes.
      { inputRetentionDays: 30, metadataRetentionDays: 20 }, { metadataRetentionDays: 7, outputRetentionDays: 8 }, { noHistory: 1 },
    ]) {
      expect((await call('PUT', '/ai/settings', body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await admin('SELECT 1 FROM ai_settings')).toEqual([]);
  });

  it('shows the defaults and changes only what is named', async () => {
    const defaults = {
      localOnly: true, dailyRequests: 500, dailyTokens: 1_000_000, concurrency: 2, inputRetentionDays: 7,
      outputRetentionDays: 7, metadataRetentionDays: 30, usageRetentionDays: 90, noHistory: false,
    };
    expect((await call('GET', '/ai/settings')).body).toEqual(defaults);
    const changed = { dailyRequests: 1, dailyTokens: 5000, concurrency: 4, noHistory: true };
    expect((await call('PUT', '/ai/settings', changed)).body).toEqual({ ...defaults, ...changed });
    const retention = { inputRetentionDays: 30, outputRetentionDays: 1, metadataRetentionDays: 90, usageRetentionDays: 365 };
    expect((await call('PUT', '/ai/settings', retention)).body).toEqual({ ...defaults, ...changed, ...retention });
    // A stored value counts when a later change is checked against it.
    expect((await call('PUT', '/ai/settings', { metadataRetentionDays: 20 })).status).toBe(422);
    expect((await call('GET', '/ai/settings')).body).toEqual({ ...defaults, ...changed, ...retention });
  });

  it('applies the configured limits and no-history option to tasks', async () => {
    const id = await ready();
    await call('PUT', '/ai/settings', { dailyRequests: 1, noHistory: true });
    await start();
    expect(await testRun(id)).toMatchObject({ state: 'succeeded', noHistory: true });
    const refused = await call('POST', `/providers/${id}/test`, { model: 'synthetic-model' }, idempotent());
    expect(refused.body.error.code).toBe('limit_reached');
    expect((await call('GET', '/ai/usage')).body.limits).toEqual({ dailyRequests: 1, dailyTokens: 1_000_000, concurrency: 2 });
  });

  it('reports what blocks a provider and the task of its last test', async () => {
    const vendor = await create('openai', null);
    expect(await find(vendor)).toMatchObject({ blockedBy: 'real_credentials_prohibited' });
    expect(await find(await create('openai_compatible', null))).toMatchObject({ blockedBy: 'not_configured' });
    const id = await ready();
    await start();
    const task = await testRun(id);
    expect(await find(id)).toMatchObject({ lastTestId: task.id, blockedBy: null });
  });
});

describe('capability validation', () => {
  const lacking = async (run: () => Promise<void>) => {
    const table = ADAPTER_CAPABILITIES as Record<string, Record<string, unknown>>;
    const declared = table.openai_compatible!;
    table.openai_compatible = { ...declared, structuredOutput: false };
    try {
      await run();
    } finally {
      table.openai_compatible = declared;
    }
  };

  it('routes and tests no task to an adapter without a needed capability', async () => {
    const id = await ready();
    await lacking(async () => {
      for (const path of ['/ai/routes/qualifyLead', '/ai/routes/default']) {
        expect((await call('PUT', path, { providerId: id, model: 'm' })).body.error.code, path).toBe('capability_missing');
      }
      const test = await call('POST', `/providers/${id}/test`, { model: 'm' }, idempotent());
      expect(test.body.error.code).toBe('capability_missing');
    });
    expect(await admin('SELECT 1 FROM ai_task_routes')).toEqual([]);
    expect(await admin('SELECT 1 FROM ai_tasks')).toEqual([]);
  });

  it('sends nothing for a queued task whose adapter lacks one when it runs', async () => {
    const id = await ready();
    const started = await call('POST', `/providers/${id}/test`, { model: 'm' }, idempotent());
    await lacking(async () => {
      await start();
      for (let i = 0; i < 200; i += 1) {
        const task = (await call('GET', `/ai/tasks/${started.body.id}`)).body;
        if (!['queued', 'running'].includes(task.state)) {
          expect(task).toMatchObject({ state: 'failed', error: 'capability_missing' });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('task did not finish');
    });
    expect(requests).toEqual([]);
  });
});

describe('routes and usage', () => {
  it('sets and removes the route of a task, with an audit entry each time', async () => {
    const id = await create();
    expect((await call('PUT', '/ai/routes/qualifyLead', { providerId: id, model: 'a/model:1' })).body).toEqual({ task: 'qualifyLead', providerId: id, model: 'a/model:1' });
    await call('PUT', '/ai/routes/qualifyLead', { providerId: id, model: 'other' });
    expect((await call('GET', '/ai/routes')).body.items).toEqual([{ task: 'qualifyLead', providerId: id, model: 'other' }]);
    expect((await call('PUT', '/ai/routes/sendEmail', { providerId: id, model: 'm' })).status).toBe(422);
    expect((await call('PUT', '/ai/routes/qualifyLead', { providerId: id, model: 'bad model' })).status).toBe(422);
    expect((await call('PUT', '/ai/routes/qualifyLead', { providerId: crypto.randomUUID(), model: 'm' })).status).toBe(404);
    expect((await call('DELETE', '/ai/routes/qualifyLead')).status).toBe(204);
    expect((await call('DELETE', '/ai/routes/qualifyLead')).status).toBe(404);
    expect((await audited()).filter((action) => action === 'ai_route.changed')).toHaveLength(3);
  });

  it('sets and removes the workspace default beside the overrides, and retiring its provider removes it', async () => {
    const id = await create();
    await call('PUT', '/ai/routes/qualifyLead', { providerId: id, model: 'own' });
    expect((await call('PUT', '/ai/routes/default', { providerId: id, model: 'shared' })).body).toEqual({ task: 'default', providerId: id, model: 'shared' });
    expect((await call('GET', '/ai/routes')).body.items).toEqual([
      { task: 'default', providerId: id, model: 'shared' },
      { task: 'qualifyLead', providerId: id, model: 'own' },
    ]);
    expect((await call('DELETE', '/ai/routes/default')).status).toBe(204);
    expect((await call('GET', '/ai/routes')).body.items).toEqual([{ task: 'qualifyLead', providerId: id, model: 'own' }]);
    await call('PUT', '/ai/routes/default', { providerId: id, model: 'shared' });
    expect((await call('DELETE', `/providers/${id}`)).status).toBe(204);
    expect((await call('GET', '/ai/routes')).body.items).toEqual([]);
    expect((await audited()).filter((action) => action === 'ai_route.changed')).toHaveLength(6);
  });

  it('reports daily usage within its retention, with the limits', async () => {
    const id = await ready();
    await start();
    await testRun(id);
    await admin("INSERT INTO ai_usage_daily VALUES ($1, current_date - 91, 'ollama', 'old', 1, 1, 1, 0, 1)", [a.workspaceId]);
    await admin("INSERT INTO ai_usage_daily VALUES ($1, current_date, 'ollama', 'foreign', 1, 1, 1, 0, 1)", [b.workspaceId]);
    const usage = (await call('GET', '/ai/usage')).body;
    expect(usage.limits).toEqual({ dailyRequests: 500, dailyTokens: 1000000, concurrency: 2 });
    expect(usage.items).toEqual([{
      day: new Date().toISOString().slice(0, 10), providerKind: 'openai_compatible', model: 'synthetic-model',
      tasks: 1, inputTokens: 3, outputTokens: 2, estimatedTokens: 0, durationMs: expect.any(Number), cost: null,
    }]);
  });
});

describe('authorization', () => {
  const routes = (id: string) => [
    ['GET', '/providers', undefined],
    ['PATCH', `/providers/${id}`, { displayName: 'taken' }],
    ['DELETE', `/providers/${id}`, undefined],
    ['POST', `/providers/${id}/test`, { model: 'm' }],
    ['GET', '/ai/routes', undefined],
    ['PUT', '/ai/routes/qualifyLead', { providerId: id, model: 'm' }],
    ['DELETE', '/ai/routes/qualifyLead', undefined],
    ['PUT', '/ai/routes/default', { providerId: id, model: 'm' }],
    ['GET', '/ai/usage', undefined],
    ['PUT', '/ai/settings', { localOnly: false }],
    ['GET', '/ai/settings', undefined],
  ] as const;

  it('allows only Owners and Admins of the workspace, from the application origin', async () => {
    const id = await ready();
    const member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
    for (const [method, path, body] of routes(id)) {
      expect((await member.client.request(method, `${base()}${path}`, body, idempotent())).status, `member ${method} ${path}`).toBe(403);
      expect((await b.owner.request(method, `${base()}${path}`, body, idempotent())).status, `outsider ${method} ${path}`).toBe(404);
      if (method !== 'GET') {
        expect((await a.owner.request(method, `${base()}${path}`, body, { ...idempotent(), origin: 'https://evil.invalid' })).status).toBe(403);
      }
      if (path.includes(id)) {
        expect((await b.owner.request(method, `${base(b)}${path}`, body, idempotent())).status, `foreign id ${method} ${path}`).toBe(404);
      }
    }
    expect((await find(id)).displayName).toBe('openai_compatible provider');
    const ad = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
    expect((await ad.client.request('GET', `${base()}/providers`)).status).toBe(200);
  });

  it('reads under the workspace lock (G13)', async () => {
    await create();
    const ad = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      await holder.query('DELETE FROM memberships WHERE user_id = $1', [ad.userId]);
      let settled = 0;
      const reads = ['/providers', '/ai/routes', '/ai/usage'].map((path) => ad.client.request('GET', `${base()}${path}`).finally(() => (settled += 1)));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(0);
      await holder.query('COMMIT');
      for (const response of await Promise.all(reads)) expect(response.status).toBe(404);
    } finally {
      await holder.end();
    }
  });
});
