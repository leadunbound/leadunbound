/** ADR-030 P04: the runner protocol through the API, with a runner played by the test. Synthetic data only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
});
afterAll(async () => {
  await app.close();
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner, headers?: Record<string, string>) => client.request(method, `${base()}${path}`, body, headers);

/** A request as a runner makes it: no cookie and no origin. */
async function runner(path: string, body: unknown, token?: string, protocol = '1') {
  const response = await fetch(`${app.url}/api/v1/runners/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'osp-runner-protocol': protocol, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const declaration = (adapterId: string, over: object = {}) => ({
  adapterId,
  capabilities: { structuredOutput: true, toolFree: true, reportsUsage: true, cancellation: true, dataDestination: 'remote', authentication: 'none', ...over },
  cliVersion: '1.0.0',
  imageDigest: `sha256:${'a'.repeat(64)}`,
});

async function pair(tenant: Tenant = a, adapters = [declaration('custom')]) {
  const code = (await tenant.owner.request('POST', `${base(tenant)}/runners/pairing-codes`)).body.code;
  const paired = await runner('pair', { code, name: 'Bench', adapters });
  expect(paired.status).toBe(200);
  const listed = (await tenant.owner.request('GET', `${base(tenant)}/runners`)).body.items.find((item: { id: string }) => item.id === paired.body.runnerId);
  return { code, token: paired.body.token as string, id: paired.body.runnerId as string, adapter: listed.adapters[0].id as string, listed };
}

/** A paired runner whose custom adapter is enabled and takes the workspace's qualifyLead tasks. */
async function ready(tenant: Tenant = a) {
  const paired = await pair(tenant);
  const url = `${base(tenant)}/runners/${paired.id}/adapters/${paired.adapter}`;
  const enabled = await tenant.owner.request('PUT', url, { enabled: true, gateEvidence: 'Isolation tests passed on this host' });
  expect(enabled.status).toBe(200);
  await tenant.owner.request('PUT', `${base(tenant)}/ai/settings`, { localOnly: false });
  const route = await tenant.owner.request('PUT', `${base(tenant)}/ai/routes/qualifyLead`, { providerId: enabled.body.providerId, model: 'fake' });
  expect(route.status).toBe(200);
  return { ...paired, providerId: enabled.body.providerId as string, url };
}

/** Tasks are queued by the services that need them; this queues one as a signed-in manager. */
async function enqueue(userId: string = a.userId, text = 'Head of Procurement') {
  const [session] = await admin<{ id: string }>('SELECT id FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
  const actor = { id: userId, sessionId: session!.id, email: '', name: '' };
  return (await app.aiTasks.enqueue(actor, a.workspaceId, crypto.randomUUID(), { task: 'qualifyLead', instructions: 'Qualify.', evidence: [{ id: 'e1', text }] })).id;
}
const task = async (id: string) => (await call('GET', `/ai/tasks/${id}`)).body;
const claim = { status: 'supported', value: 'Procurement lead', evidenceIds: ['e1'] };
const output = { fit: claim, intent: { status: 'missing', value: null, evidenceIds: [] }, reasons: [] };
const result = (leaseId: string, over: object = {}) => ({ leaseId, status: 'succeeded', output, usage: { inputTokens: 10, outputTokens: 5 }, cliVersion: '1.0.0', adapterVersion: '1', ...over });
const lease = async (token: string) => (await runner('lease', {}, token));

describe('pairing and enabling', () => {
  it('pairs once with a code made by an Owner or Admin, and lists the runner disabled', async () => {
    expect((await call('POST', '/runners/pairing-codes', undefined, member)).status).toBe(403);
    expect((await call('GET', '/runners', undefined, member)).status).toBe(403);
    const paired = await pair();
    expect(paired.listed).toMatchObject({ name: 'Bench', revokedAt: null, adapters: [{ adapterId: 'custom', enabled: false, providerId: null }] });
    expect((await runner('pair', { code: paired.code, name: 'Again', adapters: [declaration('custom')] })).status).toBe(401);
    const [stored] = await admin<{ token_hash: string; code_hash: string }>('SELECT r.token_hash, c.code_hash FROM runners r, runner_pairing_codes c');
    expect(JSON.stringify(stored)).not.toContain(paired.token);
    expect(JSON.stringify(stored)).not.toContain(paired.code);
  });

  it('refuses an expired code, unknown fields, an old protocol and a large body', async () => {
    const code = (await call('POST', '/runners/pairing-codes')).body.code;
    const body = { code, name: 'Bench', adapters: [declaration('custom')] };
    expect((await runner('pair', { ...body, executable: '/bin/sh' })).status).toBe(422);
    expect((await runner('pair', body, undefined, '0')).status).toBe(426);
    expect((await runner('pair', { ...body, name: 'x'.repeat(5000) })).status).toBe(413);
    await admin("UPDATE runner_pairing_codes SET expires_at = clock_timestamp() - interval '1 second'");
    expect((await runner('pair', body)).status).toBe(401);
  });

  it('enables no vendor adapter and none without the needed capabilities or evidence', async () => {
    const vendor = await pair(a, [declaration('claude_code')]);
    const put = (paired: { id: string; adapter: string }, body: object) => call('PUT', `/runners/${paired.id}/adapters/${paired.adapter}`, body);
    expect((await put(vendor, { enabled: true, gateEvidence: 'Isolation tests passed' })).body.error.code).toBe('gates_not_met');
    await expect(admin('UPDATE runner_adapters SET enabled = true, gate_evidence = $1', ['forced'])).rejects.toThrow(/runner_adapters_gates/);
    const tools = await pair(a, [declaration('custom', { toolFree: false })]);
    expect((await put(tools, { enabled: true, gateEvidence: 'Isolation tests passed' })).body.error.code).toBe('capability_missing');
    const bare = await pair();
    expect((await put(bare, { enabled: true })).status).toBe(422);
  });
});

describe('lease and result', () => {
  it('gives one job with nothing to execute, and accepts its result once', async () => {
    const one = await ready();
    const id = await enqueue();
    await enqueue();
    expect((await task(id)).blocked).toBe('runner_offline');
    const leased = await lease(one.token);
    expect(leased.status).toBe(200);
    expect(Object.keys(leased.body).sort()).toEqual(['adapterId', 'deadline', 'evidence', 'heartbeatMs', 'instructions', 'jobId', 'leaseId', 'limits', 'model', 'outputSchema', 'task']);
    expect(leased.body).toMatchObject({ jobId: id, task: 'qualifyLead', adapterId: 'custom', evidence: [{ id: 'e1', text: 'Head of Procurement' }] });
    // One job at a time.
    expect((await lease(one.token)).status).toBe(204);
    expect((await runner(`jobs/${id}/heartbeat`, { leaseId: leased.body.leaseId }, one.token)).body).toEqual({ cancel: false });
    const send = (body: object) => runner(`jobs/${id}/result`, body, one.token);
    expect((await send(result(leased.body.leaseId))).status).toBe(200);
    expect((await send(result(leased.body.leaseId))).status).toBe(200);
    expect((await send(result(leased.body.leaseId, { output: { ...output, reasons: [claim] } }))).body.error.code).toBe('result_conflict');
    expect((await send(result(crypto.randomUUID()))).status).toBe(404);
    expect(await task(id)).toMatchObject({ state: 'succeeded', providerKind: 'runner', output, usage: { label: 'reported', inputTokens: 10, outputTokens: 5 }, blocked: null });
  });

  it('stores nothing of an answer that does not match the schema or cites unknown evidence', async () => {
    const one = await ready();
    for (const [bad, code] of [
      [{ fit: claim }, 'invalid_schema'],
      [{ ...output, fit: { ...claim, evidenceIds: ['invented'] } }, 'unknown_evidence'],
      [{ ...output, eligible: true }, 'invalid_schema'],
    ] as const) {
      const id = await enqueue();
      const leased = await lease(one.token);
      await runner(`jobs/${id}/result`, result(leased.body.leaseId, { output: bad }), one.token);
      expect(await task(id)).toMatchObject({ state: 'failed', error: code, output: null });
    }
  });

  it('records a failure the runner reports, by code only', async () => {
    const one = await ready();
    const id = await enqueue();
    const leased = await lease(one.token);
    const send = (body: object) => runner(`jobs/${id}/result`, body, one.token);
    expect((await send(result(leased.body.leaseId, { status: 'failed', output: undefined, error: 'auth_expired', stderr: 'secret' }))).status).toBe(422);
    expect((await send(result(leased.body.leaseId, { status: 'failed', output: undefined, error: 'auth_expired', usage: null }))).status).toBe(200);
    expect(await task(id)).toMatchObject({ state: 'failed', error: 'auth_expired', usage: { label: 'estimated' } });
  });

  it('shows an adapter whose sign-in has expired as blocked until a job succeeds again, and does not retry', async () => {
    const one = await ready();
    const shown = async () => (await call('GET', '/runners')).body.items[0].adapters[0].signInExpired;
    const finish = async (over: object) => {
      const id = await enqueue();
      const leased = await lease(one.token);
      await runner(`jobs/${id}/result`, result(leased.body.leaseId, over), one.token);
    };
    expect(await shown()).toBe(false);
    await finish({ status: 'failed', output: undefined, error: 'auth_expired', usage: null });
    expect(await shown()).toBe(true);
    expect((await lease(one.token)).status).toBe(204);
    await finish({});
    expect(await shown()).toBe(false);
  });

  it('refuses large and compressed bodies', async () => {
    const one = await ready();
    const id = await enqueue();
    const leased = await lease(one.token);
    expect((await runner(`jobs/${id}/result`, result(leased.body.leaseId, { output: 'x'.repeat(300_000) }), one.token)).status).toBe(413);
    expect((await runner(`jobs/${id}/heartbeat`, { leaseId: leased.body.leaseId, pad: 'x'.repeat(5000) }, one.token)).status).toBe(413);
    const zipped = await fetch(`${app.url}/api/v1/runners/lease`, { method: 'POST', headers: { 'content-encoding': 'gzip', 'osp-runner-protocol': '1', authorization: `Bearer ${one.token}` }, body: 'x' });
    expect(zipped.status).toBe(415);
  });

  it('cancels a job on request, when its member loses the role and when the adapter is disabled', async () => {
    const one = await ready();
    const manager = await addMember(app, a.owner, a.workspaceId, 'admin@example.test', 'admin');
    const beat = async (id: string, leaseId: string) => (await runner(`jobs/${id}/heartbeat`, { leaseId }, one.token)).body;
    const cancelled = async (id: string, leaseId: string) => runner(`jobs/${id}/result`, result(leaseId, { status: 'failed', output: undefined, error: 'cancelled' }), one.token);

    const first = await enqueue();
    let leased = await lease(one.token);
    await call('POST', `/ai/tasks/${first}/cancel`);
    expect(await beat(first, leased.body.leaseId)).toEqual({ cancel: true });
    await cancelled(first, leased.body.leaseId);
    expect((await task(first)).state).toBe('cancelled');

    const second = await enqueue(manager.userId);
    leased = await lease(one.token);
    await admin("UPDATE memberships SET role = 'member' WHERE user_id = (SELECT created_by_id FROM ai_tasks WHERE id = $1)", [second]);
    expect(await beat(second, leased.body.leaseId)).toEqual({ cancel: true });
    // A result that arrives all the same is not kept.
    await runner(`jobs/${second}/result`, result(leased.body.leaseId), one.token);
    expect(await task(second)).toMatchObject({ state: 'failed', error: 'not_authorized', output: null });

    const third = await enqueue();
    leased = await lease(one.token);
    await call('PUT', `/runners/${one.id}/adapters/${one.adapter}`, { enabled: false });
    expect(await beat(third, leased.body.leaseId)).toEqual({ cancel: true });
    await runner(`jobs/${third}/result`, result(leased.body.leaseId), one.token);
    expect(await task(third)).toMatchObject({ state: 'failed', error: 'provider_unavailable' });
  });

  it('queues a job again that lapsed before its first heartbeat, and fails one that lapsed after it', async () => {
    const one = await ready();
    const lapse = () => admin("UPDATE ai_tasks SET lease_until = clock_timestamp() - interval '1 second' WHERE state = 'running'");
    const id = await enqueue();
    const first = await lease(one.token);
    await lapse();
    expect((await runner(`jobs/${id}/result`, result(first.body.leaseId), one.token)).status).toBe(404);
    const again = await lease(one.token);
    expect(again.body.jobId).toBe(id);
    expect(again.body.leaseId).not.toBe(first.body.leaseId);
    await runner(`jobs/${id}/heartbeat`, { leaseId: again.body.leaseId }, one.token);
    await lapse();
    expect((await lease(one.token)).status).toBe(204);
    expect(await task(id)).toMatchObject({ state: 'failed', error: 'runner_lost' });
  });

  it('fails a task no runner took for a day, and never one where only local AI is allowed', async () => {
    const one = await ready();
    const old = await enqueue();
    await admin("UPDATE ai_tasks SET created_at = clock_timestamp() - interval '25 hours' WHERE id = $1", [old]);
    await admin('SELECT runner_sweep(100)');
    expect(await task(old)).toMatchObject({ state: 'failed', error: 'runner_unavailable' });
    await call('PUT', '/ai/settings', { localOnly: true });
    const id = await enqueue();
    expect((await lease(one.token)).status).toBe(204);
    expect(await task(id)).toMatchObject({ state: 'failed', error: 'blocked_destination' });
  });

  it('is never taken by the worker', async () => {
    await ready();
    const id = await enqueue();
    expect(await admin('SELECT task_id FROM ai_task_outbox')).toEqual([]);
    await expect(admin('SELECT ai_claim_task($1::uuid, $2::uuid, 1000)', [id, a.workspaceId])).rejects.toThrow(/only a runner takes this task/);
    const worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: `jobs-${crypto.randomUUID()}`, aiQueueName: `ai-${crypto.randomUUID()}`, pollMs: 30, purgeMs: 30 });
    try {
      await new Promise((done) => setTimeout(done, 300));
      expect((await task(id)).state).toBe('queued');
    } finally {
      await worker.queue.obliterate({ force: true });
      await worker.aiQueue.obliterate({ force: true });
      await worker.close();
    }
  });
});

describe('tokens and workspaces', () => {
  it('refuses a request without a valid token', async () => {
    expect((await runner('lease', {})).status).toBe(401);
    expect((await runner('lease', {}, 'A'.repeat(43))).status).toBe(401);
  });

  it('gives a runner only its own workspace’s jobs', async () => {
    await ready(a);
    const other = await ready(b);
    const id = await enqueue();
    expect((await lease(other.token)).status).toBe(204);
    expect((await runner(`jobs/${id}/heartbeat`, { leaseId: crypto.randomUUID() }, other.token)).status).toBe(404);
    expect((await runner(`jobs/${id}/result`, result(crypto.randomUUID()), other.token)).status).toBe(404);
    expect((await b.owner.request('DELETE', `${base(b)}/runners/${(await call('GET', '/runners')).body.items[0].id}`)).status).toBe(404);
    expect((await call('GET', '/runners', undefined, b.owner)).status).toBe(404);
    expect((await task(id)).state).toBe('queued');
  });

  it('ends leases at once on revocation', async () => {
    const one = await ready();
    const id = await enqueue();
    const leased = await lease(one.token);
    const waiting = await enqueue();
    expect((await call('DELETE', `/runners/${one.id}`, undefined, member)).status).toBe(403);
    expect((await call('DELETE', `/runners/${one.id}`)).status).toBe(204);
    expect((await runner(`jobs/${id}/result`, result(leased.body.leaseId), one.token)).status).toBe(401);
    for (const each of [id, waiting]) expect(await task(each)).toMatchObject({ state: 'failed', error: 'runner_revoked' });
    expect((await call('GET', '/runners')).body.items[0]).toMatchObject({ revokeReason: 'revoked_by_member', adapters: [{ enabled: false }] });
  });

  it('rotates a token after a day and revokes the runner if the replaced one is used again', async () => {
    const one = await ready();
    expect((await runner('token', {}, one.token)).body.error.code).toBe('too_early');
    await admin("UPDATE runners SET token_issued_at = clock_timestamp() - interval '25 hours'");
    const rotated = await runner('token', {}, one.token);
    expect(rotated.status).toBe(200);
    // The old one still works until the new one is first used.
    expect((await lease(one.token)).status).toBe(204);
    expect((await lease(rotated.body.token)).status).toBe(204);
    expect((await lease(one.token)).status).toBe(401);
    expect((await lease(rotated.body.token)).status).toBe(401);
    expect((await call('GET', '/runners')).body.items[0].revokeReason).toBe('replaced_token_reused');
    expect(await admin("SELECT 1 FROM audit_logs WHERE action = 'runner.revoked_token_reuse'")).toHaveLength(1);
  });

  it('expires a token after seven days', async () => {
    const one = await ready();
    await admin("UPDATE runners SET token_issued_at = clock_timestamp() - interval '7 days'");
    expect((await lease(one.token)).status).toBe(401);
  });

  it('manages a runner’s provider with the runner only', async () => {
    const one = await ready();
    expect((await call('PATCH', `/providers/${one.providerId}`, { enabled: true })).body.error?.code).toBe('managed_by_runner');
    expect((await call('GET', '/providers')).body.items[0]).toMatchObject({ kind: 'runner', enabled: true, destination: { location: 'remote' } });
  });
});
