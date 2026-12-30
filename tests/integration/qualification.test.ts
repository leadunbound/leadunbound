/** P04: evidence-backed AI qualification through the gateway, against a fake provider. Synthetic only. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker } from '@osp/worker';
import { CREDENTIAL_KEYS, urls, valkeyUrl } from './env.js';
import { addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let provider: Server;
let prompts: string[];
let output: unknown;
let directory: string;
let endpoints: string;
let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
let contact: string;
let icp: string;
let signal: string;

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
  directory = await mkdtemp(join(tmpdir(), 'osp-qualify-'));
  endpoints = join(directory, 'endpoints.json');
  await writeFile(endpoints, JSON.stringify({ endpoints: { fake: { kind: 'openai_compatible', url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`, location: 'local' } } }));
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  prompts = [];
  a = await setupOwner(app);
  b = await createTenantB(app);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  const source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  const recorded = await call('POST', '/signals', { sourceId: source, title: 'Quillfeather Pumps tender, ask ada.lovelace@example.test or Ada Lovelace', url: 'https://example.test/t', type: 'public_tender' });
  signal = recorded.body.id;
  const converted = await call('POST', `/signals/${signal}/convert`, { name: 'Quillfeather Pumps', domain: 'quillfeather.example.test', country: 'DE' });
  const company = converted.body.id;
  contact = (await call('POST', '/contacts', { sourceId: source, basis: 'legitimate_interests', email: 'ada.lovelace@example.test', firstName: 'Ada', lastName: 'Lovelace', jobTitle: 'Buyer', companyId: company })).body.id;
  icp = (await call('POST', '/icps', { name: 'ICP', criteria: { titles: ['Buyer'], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } })).body.id;
  const providerId = crypto.randomUUID();
  await admin("INSERT INTO ai_providers (id, workspace_id, kind, display_name, endpoint_name, enabled, credential_version) VALUES ($1, $2, 'openai_compatible', 'Fake', 'fake', true, 0)", [providerId, a.workspaceId]);
  await admin("INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ($1, 'qualifyLead', $2, 'synthetic-model')", [a.workspaceId, providerId]);
  output = {
    fit: { status: 'supported', value: 'Buyer in Germany', evidenceIds: ['job-title', 'company-country'] },
    intent: { status: 'supported', value: 'An open tender', evidenceIds: [`signal-${signal}`] },
    reasons: [{ status: 'missing', value: null, evidenceIds: [] }],
  };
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
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const qualify = (key: string = crypto.randomUUID(), client: Client = a.owner) => client.request('POST', `${base()}/leads/${contact}/qualifications`, { icpId: icp }, { 'idempotency-key': key });
const list = async () => (await call('GET', `/leads/${contact}/qualifications`)).body.items;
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
const settled = async () => {
  for (let i = 0; i < 100; i++) {
    const items = await list();
    if (items[0] && !['queued', 'running'].includes(items[0].state)) return items;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the task did not finish');
};

describe('lead qualification', () => {
  it('stores validated claims for the ICP version, and sends no name or address', async () => {
    worker = await start();
    expect((await qualify()).status).toBe(202);
    const [item] = await settled();
    expect(item).toMatchObject({ icpId: icp, icpVersion: 1, state: 'succeeded', createdBy: a.userId, claims: output });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('tender');
    expect(prompts[0]).toContain('job-title');
    for (const hidden of ['ada', 'Ada', 'Lovelace', 'Quillfeather', 'quillfeather', 'example.test']) expect(prompts[0], hidden).not.toContain(hidden);
    // It stays after the task's content has gone.
    await admin('DELETE FROM ai_tasks');
    expect((await list())[0]).toMatchObject({ state: 'succeeded', claims: output });
  });

  it('keeps nothing of an answer that cites evidence it was not given', async () => {
    worker = await start();
    output = { ...(output as object), fit: { status: 'supported', value: 'Certain', evidenceIds: ['invented'] } };
    await qualify();
    expect((await settled())[0]).toMatchObject({ state: 'failed', error: 'unknown_evidence', claims: null });
  });

  it('is asked once per key, and grants no eligibility or review', async () => {
    const key = crypto.randomUUID();
    const first = await qualify(key);
    expect((await qualify(key)).body).toEqual(first.body);
    expect(await list()).toHaveLength(1);
    expect((await call('GET', `/contacts/${contact}/eligibility`)).body.result).toBe('unknown');
    expect((await call('GET', `/contacts/${contact}`)).body.review).toBeNull();
  });

  it('is for Owners and Admins, never for a blocked contact or with history off', async () => {
    expect((await qualify(undefined, member)).status).toBe(403);
    expect((await call('GET', `/leads/${contact}/qualifications`, undefined, member)).status).toBe(403);
    expect((await b.owner.request('GET', `${base(b)}/leads/${contact}/qualifications`)).status).toBe(404);
    await admin('INSERT INTO ai_settings (workspace_id, no_history) VALUES ($1, true)', [a.workspaceId]);
    expect((await qualify()).body.error.code).toBe('history_off');
    await admin('UPDATE ai_settings SET no_history = false');
    await call('POST', '/suppressions', { kind: 'email', value: 'ada.lovelace@example.test' });
    expect((await qualify()).status).toBe(404);
    expect(await admin('SELECT id FROM ai_tasks')).toEqual([]);
  });

  it('is part of the person’s export and goes with them', async () => {
    worker = await start();
    await qualify();
    await settled();
    expect((await call('GET', `/contacts/${contact}/export`)).body.qualifications[0].claims).toEqual(output);
    await call('DELETE', `/contacts/${contact}`);
    expect(await admin('SELECT id FROM lead_qualifications')).toEqual([]);
  });
});
it('DEMO draft v1 uses a bound qualification, knowledge and a fake provider. It never approves its own result',async()=>{
 worker=await start();
 await admin("UPDATE contacts SET email='buyer@example.test', email_key='buyer@example.test' WHERE id=$1",[contact]);
 await admin("INSERT INTO company_facts(workspace_id,company_id,field,value,source_url,recorded_by_id) SELECT workspace_id,company_id,'industry','Pumps','https://example.test/',$2 FROM contacts WHERE id=$1",[contact,a.userId]);
 await admin("INSERT INTO ai_task_routes(workspace_id,task,provider_id,model) SELECT workspace_id,'generateMessage',provider_id,model FROM ai_task_routes WHERE workspace_id=$1",[a.workspaceId]);
 expect((await qualify()).status).toBe(202);
 await settled();
 const agentId=(await call('POST','/agents',{name:'DEMO',icpId:icp})).body.id;
 const c=await call('POST','/campaigns',{agentId,language:'en',goal:'Demo',tone:'Formal',budget:1,delays:[0]});
 const path='/campaigns/'+c.body.id+'/drafts';
 const proposal=async(body:string)=>{
  output={subject:'Demo',body,claims:[{status:'supported',value:'Buyer',evidenceIds:['role']}]};
  const r=await call('POST',path,{contactId:contact,step:1,generate:crypto.randomUUID()});
  expect(r.status,JSON.stringify(r.body)).toBe(201);
  const taskId=r.body.taskId;
  await expect.poll(async()=> (await admin('SELECT state FROM ai_tasks WHERE id=$1',[taskId]))[0]?.state).toBe('succeeded');
  return call('POST',path,{contactId:contact,step:1,taskId});
 };
 expect((await proposal('As we discussed, a demo')).status).toBe(409);
 expect((await proposal('Would a demo help a Buyer?')).body.decision).toBe('pending');
 expect(await admin('SELECT id FROM outreach_attempts')).toHaveLength(0);
});

it('DEMO N02 blocks a personalized draft when the role evidence conflicts, and keeps the manual draft', async () => {
  worker = await start();
  await admin("UPDATE contacts SET email='buyer@example.test', email_key='buyer@example.test' WHERE id=$1", [contact]);
  await admin("INSERT INTO company_facts(workspace_id,company_id,field,value,source_url,recorded_by_id) SELECT workspace_id,company_id,'industry','Pumps','https://example.test/',$2 FROM contacts WHERE id=$1", [contact, a.userId]);
  output = { ...(output as object), reasons: [{ status: 'contradictory', value: null, evidenceIds: ['job-title'] }] };
  expect((await qualify()).status).toBe(202);
  await settled();
  const agentId = (await call('POST', '/agents', { name: 'DEMO', icpId: icp })).body.id;
  const c = await call('POST', '/campaigns', { agentId, language: 'en', goal: 'Demo', tone: 'Formal', budget: 1, delays: [0] });
  const path = '/campaigns/' + c.body.id + '/drafts';
  const refused = await call('POST', path, { contactId: contact, step: 1, generate: crypto.randomUUID() });
  expect(refused.status).toBe(409);
  expect(refused.body.error.message).toContain('consistent role');
  expect((await call('POST', path, { contactId: contact, step: 1, subject: 'Demo', body: 'Would a demo help?' })).status).toBe(201);
});

it('DEMO P06 labels a reply and proposes an answer through the fake provider, changing no block or hold', async () => {
  worker = await start();
  await admin("INSERT INTO ai_task_routes(workspace_id,task,provider_id,model) SELECT workspace_id,t,provider_id,model FROM ai_task_routes CROSS JOIN unnest(ARRAY['classifyReply','draftReply']) t WHERE workspace_id=$1", [a.workspaceId]);
  const agentId = (await call('POST', '/agents', { name: 'DEMO' })).body.id;
  const [c] = await admin("INSERT INTO campaigns(workspace_id,agent_id,goal,tone,language,delays,budget) VALUES($1,$2,'Demo','Formal','en','{0}',1) RETURNING id", [a.workspaceId, agentId]);
  const [e] = await admin("INSERT INTO enrollments(workspace_id,campaign_id,contact_id,address,state) VALUES($1,$2,$3,'ada.lovelace@example.test','replied') RETURNING id", [a.workspaceId, c!.id, contact]);
  const [talk] = await admin("INSERT INTO conversations(workspace_id,enrollment_id,contact_id,address,label,held) VALUES($1,$2,$3,'ada.lovelace@example.test','uncertain',true) RETURNING id", [a.workspaceId, e!.id, contact]);
  await admin("INSERT INTO inbox_messages(workspace_id,conversation_id,direction,message_id,subject,body) VALUES($1,$2,'in','<r@x>','Re: Demo','Ada here. We want a demo for Quillfeather Pumps.')", [a.workspaceId, talk!.id]);
  const path = '/conversations/' + talk!.id;
  const run = async (action: string, answer: unknown) => {
    output = answer;
    const r = await call('POST', path + action, { generate: crypto.randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await expect.poll(async () => (await admin('SELECT state FROM ai_tasks WHERE id=$1', [r.body.taskId]))[0]?.state, { timeout: 8000 }).toBe('succeeded');
    return call('POST', path + action, { taskId: r.body.taskId });
  };
  expect((await run('/classify', { category: { status: 'inferred', value: 'interested', evidenceIds: ['message'] } })).body).toMatchObject({ label: 'uncertain', labelSource: 'ai', held: true });
  expect((await run('/classify', { category: { status: 'supported', value: 'interested', evidenceIds: ['message'] } })).body).toMatchObject({ label: 'interested', held: true });
  expect((await run('/classify', { category: { status: 'supported', value: 'unsubscribe', evidenceIds: ['message'] } })).body).toMatchObject({ label: 'unsubscribe', held: true });
  expect(await admin('SELECT id FROM suppression_entries')).toEqual([]);
  expect(JSON.stringify(prompts)).not.toContain('Quillfeather Pumps.');
  expect((await run('/draft-reply', { body: 'Glad you want a demo.', claims: [{ status: 'supported', value: 'want a demo', evidenceIds: ['message'] }] })).body).toEqual({ subject: 'Re: Demo', body: 'Glad you want a demo.' });
  expect((await run('/draft-reply', { body: 'As we discussed.', claims: [{ status: 'supported', value: 'want a demo', evidenceIds: ['message'] }] })).status).toBe(409);
  expect((await run('/draft-reply', { body: 'You employ 500 people.', claims: [{ status: 'supported', value: '500 people', evidenceIds: ['message'] }] })).status).toBe(409);
  expect((await call('POST', path + '/classify', { generate: crypto.randomUUID() }, member)).status).toBe(403);
  expect(await admin("SELECT id FROM inbox_messages WHERE direction='out'")).toEqual([]);
});
