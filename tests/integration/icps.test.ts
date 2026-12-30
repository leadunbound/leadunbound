import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { CREDENTIAL_KEYS, urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

/** A fake provider: synthetic content only. */
const claim = (value: string) => ({ status: 'inferred', value, evidenceIds: [] });
const OUTPUT = { industries: [claim('Water')], companySizes: [claim('50-200')], regions: [claim('DE'), claim('Europe')], roles: [claim('Buyer')], exclusions: [claim('Resellers')] };

let provider: Server;
let prompts: string[];
let output: unknown;
let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
let directory: string;
let endpoints: string;

beforeAll(async () => {
  provider = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      prompts.push(body);
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(output) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  directory = await mkdtemp(join(tmpdir(), 'osp-icp-'));
  endpoints = join(directory, 'endpoints.json');
  await writeFile(endpoints, JSON.stringify({ endpoints: { fake: { kind: 'openai_compatible', url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`, location: 'local' } } }));
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  prompts = [];
  output = OUTPUT;
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
});
afterEach(async () => {
  await worker?.queue.obliterate({ force: true });
  await worker?.aiQueue.obliterate({ force: true });
  await worker?.close();
  worker = undefined;
});
afterAll(async () => {
  await app.close();
  provider.closeAllConnections();
  provider.close();
  await rm(directory, { recursive: true, force: true });
});

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner, headers?: Record<string, string>) => client.request(method, `${base()}${path}`, body, headers);
const create = async (criteria: unknown = { titles: ['CTO'] }, client: Client = a.owner) => (await call('POST', '/icps', { name: 'Utilities', criteria }, client)).body;
const list = async (client: Client = a.owner) => (await call('GET', '/icps', undefined, client)).body.items;
const versions = async (id: string) => (await call('GET', `/icps/${id}/versions`)).body.items;
const propose = (id: string, client: Client = a.owner, key: string = crypto.randomUUID()) => call('POST', `/icps/${id}/proposals`, undefined, client, { 'idempotency-key': key });
const accept = (id: string, proposalId: string, body: unknown, client: Client = a.owner) => call('POST', `/icps/${id}/proposals/${proposalId}/accept`, body, client);

async function setUpAi() {
  const id = crypto.randomUUID();
  await admin("INSERT INTO ai_providers (id, workspace_id, kind, display_name, endpoint_name, enabled) VALUES ($1, $2, 'openai_compatible', 'Fake', 'fake', true)", [id, a.workspaceId]);
  await admin("INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ($1, 'suggestICP', $2, 'synthetic-model')", [a.workspaceId, id]);
  await call('PATCH', '/business-profile', { add: [{ kind: 'offering', content: 'We make pumps for water utilities' }] });
  worker = await startWorker({
    databaseUrl: urls.worker,
    valkeyUrl,
    queueName: `icp-${crypto.randomUUID()}`,
    aiQueueName: `icp-ai-${crypto.randomUUID()}`,
    pollMs: 30,
    heartbeatMs: 50,
    purgeMs: 3_600_000,
    credentialPrivateKey: CREDENTIAL_KEYS.privateKey,
    endpointsFile: endpoints,
  });
}

/** An ICP with a finished proposal waiting. */
async function proposed() {
  await setUpAi();
  const icp = await create();
  return { id: icp.id as string, proposalId: await finished(icp.id) };
}

async function finished(id: string): Promise<string> {
  const { proposalId } = (await propose(id)).body;
  for (let i = 0; i < 200; i += 1) {
    const found = (await list()).find((item: { id: string }) => item.id === id);
    if (!['queued', 'running'].includes(found.proposal.status)) return proposalId;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('proposal did not finish');
}

describe('manual ICPs', () => {
  it('creates and edits by hand with no provider, keeping every version', async () => {
    const made = await call('POST', '/icps', { name: 'Utilities', criteria: { titles: ['CTO'], countries: ['DE'] } }, member);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: 'Utilities', version: 1, proposal: null, criteria: { titles: ['CTO'], countries: ['DE'], industries: [], companyTypes: [], companySizes: [], exclusions: { industries: [] } } });
    const edited = await call('POST', `/icps/${made.body.id}/versions`, { baseVersion: 1, criteria: { exclusions: { industries: ['Resellers'] } } }, member);
    expect([edited.status, edited.body.version]).toEqual([201, 2]);
    expect(await versions(made.body.id)).toMatchObject([
      { version: 2, source: 'entered', criteria: { titles: [], exclusions: { industries: ['Resellers'] } } },
      { version: 1, source: 'entered', criteria: { titles: ['CTO'], countries: ['DE'] } },
    ]);
    // The same criteria again are not a new version; a name change needs none.
    const renamed = await call('POST', `/icps/${made.body.id}/versions`, { baseVersion: 2, name: 'Water', criteria: { exclusions: { industries: ['Resellers'] } } });
    expect(renamed.body).toMatchObject({ name: 'Water', version: 2 });
  });

  it('refuses a stale edit, bad input and too many profiles', async () => {
    const icp = await create();
    await call('POST', `/icps/${icp.id}/versions`, { baseVersion: 1, criteria: {} });
    expect((await call('POST', `/icps/${icp.id}/versions`, { baseVersion: 1, criteria: { titles: ['x'] } })).body.error.code).toBe('version_conflict');
    for (const body of [{ name: '', criteria: {} }, { name: 'x', criteria: { score: 90 } }, { name: 'x' }]) {
      expect((await call('POST', '/icps', body)).status, JSON.stringify(body)).toBe(422);
    }
    await admin('INSERT INTO icp_profiles (id, workspace_id, name, current_version, created_by_id) SELECT gen_random_uuid(), $1, $2, 1, $3 FROM generate_series(1, 49)', [a.workspaceId, 'filler', a.userId]);
    expect((await call('POST', '/icps', { name: 'one more', criteria: {} })).body.error.code).toBe('limit_reached');
  });

  it('keeps versions unchangeable and workspaces apart, and gives the worker nothing', async () => {
    const icp = await create();
    expect((await b.owner.request('GET', `${base(b)}/icps`)).body.items).toEqual([]);
    expect((await b.owner.request('GET', `${base(b)}/icps/${icp.id}/versions`)).status).toBe(404);
    expect((await b.owner.request('POST', `${base(b)}/icps/${icp.id}/versions`, { baseVersion: 1, criteria: {} })).status).toBe(404);
    expect((await b.owner.request('GET', `${base(a)}/icps`)).status).toBe(404);
    const run = async (url: string, sql: string, workspace = a.workspaceId, user = a.userId) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [workspace, user]);
        return (await client.query(sql)).rowCount;
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        await client.end();
      }
    };
    for (const table of ['icp_profiles', 'icp_versions']) {
      await expect(run(urls.worker, `SELECT * FROM ${table}`)).rejects.toThrow(/permission denied/);
      expect(await run(urls.app, `SELECT * FROM ${table}`, b.workspaceId, b.userId), table).toBe(0);
    }
    await expect(run(urls.app, "UPDATE icp_versions SET criteria = '{}'")).rejects.toThrow(/permission denied/);
    await expect(run(urls.app, 'DELETE FROM icp_versions')).rejects.toThrow(/permission denied/);
  });
});

describe('AI proposals', () => {
  it('shows a diff, changes nothing until accepted, then makes one new version', async () => {
    const { id, proposalId } = await proposed();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('We make pumps');
    const [waiting] = await list();
    expect(waiting).toMatchObject({
      version: 1,
      criteria: { titles: ['CTO'], countries: [] },
      proposal: { id: proposalId, status: 'succeeded', add: { titles: ['Buyer'], countries: ['DE'], industries: ['Water'], companySizes: ['50-200'] }, exclusions: ['Resellers'], unusable: ['Europe'] },
    });
    const done = await accept(id, proposalId, { baseVersion: 1, changes: { titles: ['Buyer'], countries: ['DE'] } });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ version: 2, proposal: null, criteria: { titles: ['CTO', 'Buyer'], countries: ['DE'], industries: [] } });
    expect((await versions(id)).map((v: { source: string }) => v.source)).toEqual(['proposal', 'entered']);
    expect((await accept(id, proposalId, { baseVersion: 2 })).body.error.code).toBe('proposal_unavailable');
  });

  it('accepts everything by default and discards with an empty choice', async () => {
    const { id, proposalId } = await proposed();
    // A suggested exclusion is added only under the field the person picks.
    const all = await accept(id, proposalId, { baseVersion: 1 });
    expect(all.body.criteria).toMatchObject({ titles: ['CTO', 'Buyer'], exclusions: { industries: [] } });
    const second = await finished(id);
    expect((await accept(id, second, { baseVersion: 2, changes: { exclusions: { titles: ['CEO'] } } })).body.error.code).toBe('not_proposed');
    const placed = await accept(id, second, { baseVersion: 2, changes: { exclusions: { industries: ['Resellers'] } } });
    expect(placed.body).toMatchObject({ version: 3, criteria: { exclusions: { industries: ['Resellers'], titles: [] } } });
    const third = (await propose(id)).body.proposalId;
    const discarded = await accept(id, third, { baseVersion: 3, changes: {} });
    expect(discarded.body).toMatchObject({ version: 3, proposal: null });
  });

  it('refuses values that were not proposed, a stale version and another profile', async () => {
    const { id, proposalId } = await proposed();
    expect((await accept(id, proposalId, { baseVersion: 1, changes: { titles: ['CEO'] } })).body.error.code).toBe('not_proposed');
    const other = await create();
    expect((await accept(other.id, proposalId, { baseVersion: 1 })).body.error.code).toBe('proposal_unavailable');
    await call('POST', `/icps/${id}/versions`, { baseVersion: 1, criteria: { titles: ['COO'] } });
    expect((await accept(id, proposalId, { baseVersion: 1 })).body.error.code).toBe('version_conflict');
    expect((await list())[0].criteria.titles).toEqual(['COO']);
  });

  it('applies only one of two simultaneous accepts', async () => {
    const { id, proposalId } = await proposed();
    const results = await Promise.all([accept(id, proposalId, { baseVersion: 1 }), accept(id, proposalId, { baseVersion: 1 })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await versions(id)).toHaveLength(2);
  });

  it('is for Owners and Admins; a member sees no proposal', async () => {
    const { id, proposalId } = await proposed();
    expect((await propose(id, member)).status).toBe(403);
    expect((await accept(id, proposalId, { baseVersion: 1 }, member)).status).toBe(403);
    expect((await list(member))[0].proposal).toBeNull();
  });

  it('rejects output outside the schema and needs knowledge and a kept history', async () => {
    const icp = await create();
    expect((await propose(icp.id)).body.error.code).toBe('no_knowledge');
    await setUpAi();
    output = { industries: 'Water' };
    const { proposalId } = (await propose(icp.id)).body;
    for (let i = 0; i < 200 && ['queued', 'running'].includes((await list())[0].proposal.status); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await list())[0].proposal).toMatchObject({ status: 'failed', add: null });
    expect((await accept(icp.id, proposalId, { baseVersion: 1 })).body.error.code).toBe('proposal_unavailable');
    await admin('INSERT INTO ai_settings (workspace_id, no_history) VALUES ($1, true)', [a.workspaceId]);
    expect((await propose(icp.id)).body.error.code).toBe('proposal_unavailable');
  });
});
