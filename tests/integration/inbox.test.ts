/** DEMO synthetic P06: replies, stops and bounces through an in-memory mailbox, and the real transport against GreenMail. */
import { createRequire } from 'node:module';
import { startWorker } from '@osp/worker';
import { urls, valkeyUrl , mailPorts } from './env.js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { addMember, admin, createTenantB, openWindow, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

type Config = Parameters<typeof startWorker>[0];
type Transport = NonNullable<Config['transport']>;
type Inbound = Awaited<ReturnType<Transport['fetch']>>['mails'][number];
type Sent = Parameters<Transport['send']>[0];

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
let source: string;
let contact: string;
let worker: Awaited<ReturnType<typeof startWorker>> | undefined;

beforeAll(async () => { app = await startApp(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  await openWindow(a.workspaceId);
  member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
  source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
  contact = await person('buyer@example.test');
});
afterEach(async () => { await worker?.close(); worker = undefined; });
afterAll(async () => { await app.close(); });

const base = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, path: string, body?: unknown, client: Client = a.owner) => client.request(method, `${base()}${path}`, body);
const post = (path: string, data: unknown = {}, client?: Client) => call('POST', path, data, client);
const person = async (email: string) => (await post('/contacts', { sourceId: source, basis: 'legitimate_interests', email, country: 'DE' })).body.id as string;

/** A campaign for one recipient with every step approved and activated. */
async function campaign(delays = [0, 24], id = contact) {
  const agentId = (await post('/agents', { name: 'DEMO ' + crypto.randomUUID() })).body.id;
  const c = await post('/campaigns', { agentId, goal: 'Demo', tone: 'Formal', language: 'en', delays, budget: 3 });
  const path = '/campaigns/' + c.body.id;
  await post('/mailbox', { connected: true, fixture: 'pass', dailyLimit: 3 });
  await post('/eligibility-policies', { jurisdiction: 'DE', channel: 'email', permittedBases: ['legitimate_interests'], consentEvidenceRequired: false, legalReviewer: 'Synthetic Reviewer', reviewedOn: '2026-12-01' });
  await post('/leads/' + id + '/review', { decision: 'approve' });
  await post('/contacts/' + id + '/permissions', { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO'] });
  const drafts: string[] = [];
  const approvals: number[] = [];
  for (let step = 1; step <= delays.length; step++) {
    const d = await post(path + '/drafts', { contactId: id, step, subject: 'DEMO', body: 'Would a demo help?' });
    drafts.push('/drafts/' + d.body.id);
    approvals.push((await post(drafts.at(-1) + '/approve')).status);
  }
  const activated = await post(path + '/activate');
  return { path, activated, approvals, drafts };
}

/** An in-memory mailbox: what was sent, and what the test lets arrive. */
async function start(outcome: 'accepted' | 'timeout' = 'accepted') {
  const sent: Sent[] = [];
  const arrived: Inbound[] = [];
  const box = { down: false };
  const transport: Transport = {
    name: 'test',
    send: (message) => { sent.push(message); return outcome; },
    fetch: async (cursor) => {
      if (box.down) throw new Error('unreachable');
      return { validity: '1', mails: arrived.filter((mail) => mail.uid > (cursor?.uid ?? 0)) };
    },
  };
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, syncMs: 50, transport });
  const receive = (mail: Partial<Inbound>) => {
    const uid = arrived.length + 1;
    arrived.push({ uid, messageId: `<in-${uid}-${crypto.randomUUID()}@elsewhere.test>`, from: 'buyer@example.test', subject: 'Re: DEMO', text: 'Tell me more.', refs: [], own: false, autoSubmitted: false, bounce: null, ...mail });
  };
  return { sent, receive, box };
}
const ref = (sent: Sent) => [sent.idempotencyKey];
const state = async () => (await admin('SELECT state FROM enrollments ORDER BY state'))[0]?.state;
const firstSent = async (sent: Sent[]) => expect.poll(async () => (await admin("SELECT id FROM outreach_attempts WHERE outcome='sent'")).length, { timeout: 8000 }).toBe(sent.length || 1);
const due = async () => {
  await admin("UPDATE outreach_attempts SET attempted_at=now()-interval '25 hours'; UPDATE enrollments SET due_at=now()");
  return (await admin('SELECT outreach_schedule() AS queued'))[0]?.queued;
};
const inbox = async (client: Client = a.owner) => (await call('GET', '/inbox', undefined, client)).body.items as { id: string; label: string; held: boolean; address: string }[];

it('stops every later step on any reply and holds the address for a person', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!) });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  expect(await due()).toBe(0);
  expect(sent).toHaveLength(1);
  expect(await inbox()).toMatchObject([{ address: 'buyer@example.test', label: 'uncertain', held: true }]);
  expect((await admin('SELECT replied_at IS NOT NULL AS replied FROM outreach_attempts'))[0]?.replied).toBe(true);
  expect((await admin('SELECT state FROM campaigns'))[0]?.state).toBe('completed');
  expect(await admin('SELECT id FROM suppression_entries')).toEqual([]);
  // A new campaign to the same address waits too.
  const next = await campaign([0]);
  expect(next.approvals).toEqual([409]);
  expect(next.activated.status).toBe(409);
  const id = (await inbox())[0]!.id;
  expect((await post(`/conversations/${id}/resolve`, { action: 'release' }, member)).status).toBe(403);
  expect((await post(`/conversations/${id}/resolve`, { action: 'release' })).status).toBe(201);
  expect((await post(next.drafts[0] + '/approve')).status).toBe(201);
  expect((await post(next.path + '/activate')).status).toBe(201);
});

it('blocks the address on an unambiguous stop request, without any AI provider', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!), text: 'Please unsubscribe me.\n\n> Would a demo help?' });
  await expect.poll(state, { timeout: 8000 }).toBe('unsubscribed');
  expect(await admin('SELECT kind FROM suppression_entries')).toEqual([{ kind: 'email' }]);
  expect(await admin("SELECT id FROM audit_logs WHERE action='contact.suppressed'")).toHaveLength(1);
  expect(await admin('SELECT id FROM ai_tasks')).toEqual([]);
  expect((await admin('SELECT unsubscribed_at IS NOT NULL AS out FROM outreach_attempts'))[0]?.out).toBe(true);
  // A Member is not told who opted out (ELIGIBILITY.md).
  expect(await inbox()).toMatchObject([{ label: 'unsubscribe', held: false }]);
  expect(await inbox(member)).toEqual([]);
  const id = (await inbox())[0]!.id;
  expect((await call('GET', '/conversations/' + id, undefined, member)).status).toBe(404);
  expect((await campaign([0])).activated.status).toBe(409);
});

it('does not treat the quoted footer of our own message as a stop request', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!), text: `Sounds good.\n\nOn Monday Demo Sender wrote:\n> ${sent[0]!.body}` });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  expect(await admin('SELECT id FROM suppression_entries')).toEqual([]);
});

it('records a permanent bounce, pauses the campaign and takes a duplicate once', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  const bounce = { messageId: '<bounce@mail.test>', from: 'mailer-daemon@mail.test', refs: ref(sent[0]!), bounce: { permanent: true, recipient: 'buyer@example.test' } };
  receive(bounce);
  receive(bounce);
  await expect.poll(state, { timeout: 8000 }).toBe('bounced');
  await expect.poll(async () => (await admin('SELECT last_uid::int AS uid FROM inbox_cursor'))[0]?.uid, { timeout: 8000 }).toBe(2);
  expect(await admin('SELECT id FROM inbox_messages')).toHaveLength(1);
  expect((await admin('SELECT verification FROM contacts WHERE id=$1', [contact]))[0]?.verification).toBe('bounced');
  expect(await inbox()).toMatchObject([{ label: 'bounce', held: false }]);
  expect(await admin("SELECT id FROM audit_logs WHERE action='inbound.bounce'")).toHaveLength(1);
});

it('keeps one conversation when mail arrives late or out of order', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!), text: 'Please stop emailing me.' });
  await expect.poll(state, { timeout: 8000 }).toBe('unsubscribed');
  // An older out-of-office answer that arrives afterwards changes neither the block nor the state.
  receive({ refs: ref(sent[0]!), text: 'I am away.', autoSubmitted: true });
  await expect.poll(async () => (await admin('SELECT id FROM inbox_messages')).length, { timeout: 8000 }).toBe(2);
  expect(await state()).toBe('unsubscribed');
  expect(await admin('SELECT id FROM conversations')).toHaveLength(1);
  expect(await admin('SELECT id FROM suppression_entries')).toHaveLength(1);
});

it('matches by sender without a thread reference, and ignores a stranger', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ from: 'stranger@elsewhere.test', text: 'unsubscribe' });
  receive({ text: 'Tell me more.' });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  expect(await admin('SELECT id FROM inbox_messages')).toHaveLength(1);
  expect(await admin('SELECT id FROM suppression_entries')).toEqual([]);
});

// R-46: an address alone does not show who sent a message. Without our thread reference or a passed authentication
// check, a message stops what is pending and waits for a person; it blocks nothing and pauses nothing for good.
it('holds an unverified stop request or bounce for a person instead of acting on it for good', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ text: 'Please unsubscribe me.' });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  receive({ from: 'buyer@example.test', text: 'gone', bounce: { permanent: true, recipient: 'buyer@example.test' } });
  await expect.poll(async () => (await admin('SELECT id FROM inbox_messages')).length, { timeout: 8000 }).toBe(2);
  expect(await due()).toBe(0);
  expect(await admin('SELECT id FROM suppression_entries')).toEqual([]);
  expect((await admin('SELECT verification FROM contacts WHERE id=$1', [contact]))[0]?.verification).toBe('unverified');
  expect((await admin('SELECT unsubscribed_at FROM outreach_attempts'))[0]?.unsubscribed_at).toBeNull();
  expect((await admin('SELECT state FROM campaigns'))[0]?.state).not.toBe('paused');
  expect(await inbox()).toMatchObject([{ held: true, verified: false }]);
});

it('acts on a stop request by address once the mail server has authenticated its sender', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ text: 'Please unsubscribe me.', authenticated: true });
  await expect.poll(state, { timeout: 8000 }).toBe('unsubscribed');
  expect(await admin('SELECT kind FROM suppression_entries')).toEqual([{ kind: 'email' }]);
  expect(await inbox()).toMatchObject([{ held: false, verified: true }]);
});

it('sends nothing while the mailbox cannot be read', async () => {
  const { path } = await campaign();
  const { sent, box } = await start();
  await firstSent(sent);
  box.down = true;
  await due();
  await expect.poll(async () => (await admin('SELECT state FROM campaigns'))[0]?.state, { timeout: 8000 }).toBe('paused');
  expect(sent).toHaveLength(1);
  box.down = false;
  expect((await post(path + '/resume')).status).toBe(201);
});

it('takes its own copy of an unclear send as proof of acceptance', async () => {
  await campaign([0]);
  const { sent, receive } = await start('timeout');
  await expect.poll(state, { timeout: 8000 }).toBe('delivery_unknown');
  receive({ own: true, from: 'demo@example.test', messageId: sent[0]!.headers['Message-ID'], refs: ref(sent[0]!) });
  await expect.poll(async () => (await admin('SELECT mailbox_proof AS proof FROM outreach_attempts'))[0]?.proof, { timeout: 8000 }).toBe('found');
  const id = (await admin('SELECT id FROM enrollments'))[0]?.id;
  expect((await post('/enrollments/' + id + '/reconcile', { messageId: sent[0]!.idempotencyKey })).body.outcome).toBe('found');
  expect(sent).toHaveLength(1);
});

it('sends a reply written by an Owner once, in the thread, under the same checks', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ messageId: '<their-1@elsewhere.test>', refs: ref(sent[0]!) });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  const id = (await inbox())[0]!.id;
  const reply = { subject: 'Re: DEMO', body: 'Here is more.' };
  expect((await post(`/conversations/${id}/send`, reply, member)).status).toBe(403);
  // A reply counts against the mailbox ramp like any message: on day one, a second one is refused.
  expect((await post(`/conversations/${id}/send`, reply)).status).toBe(201);
  await expect.poll(async () => (await admin("SELECT reason FROM inbox_messages WHERE direction='out'"))[0]?.reason, { timeout: 8000 }).toBe('budget');
  await admin("UPDATE outreach_attempts SET attempted_at=now()-interval '25 hours'; DELETE FROM inbox_messages WHERE direction='out'");
  expect((await post(`/conversations/${id}/send`, reply)).status).toBe(201);
  await expect.poll(async () => (await admin("SELECT send_state FROM inbox_messages WHERE direction='out'"))[0]?.send_state, { timeout: 8000 }).toBe('sent');
  expect(sent).toHaveLength(2);
  expect(sent[1]!.headers).toMatchObject({ 'In-Reply-To': '<their-1@elsewhere.test>' });
  expect(sent[1]!.body).toContain('Unsubscribe: ');
  const detail = (await call('GET', '/conversations/' + id)).body;
  expect(detail.messages.map((m: { direction: string }) => m.direction)).toEqual(['in', 'out']);
  expect((await call('GET', '/contacts/' + contact + '/export')).body.conversations[0].messages).toHaveLength(2);
  // Blocked after the reply was queued: the worker refuses it.
  await post('/suppressions', { kind: 'email', value: 'buyer@example.test' });
  expect((await post(`/conversations/${id}/send`, reply)).status).toBe(409);
});

it('keeps conversations inside their workspace and removes them with the contact', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!) });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  const id = (await inbox())[0]!.id;
  expect((await b.owner.request('GET', `${base(b)}/inbox`)).body.items).toEqual([]);
  expect((await b.owner.request('GET', `${base(b)}/conversations/${id}`)).status).toBe(404);
  expect((await b.owner.request('GET', `${base()}/conversations/${id}`)).status).toBe(404);
  expect((await call('PATCH', '/conversations/' + id, { label: 'interested' })).status).toBe(200);
  expect(await inbox()).toMatchObject([{ label: 'interested', held: true }]);
  expect((await call('DELETE', '/contacts/' + contact)).status).toBe(204);
  expect(await admin('SELECT id FROM conversations')).toEqual([]);
  expect(await admin('SELECT id FROM inbox_messages')).toEqual([]);
});

it('sends and receives through a real SMTP and IMAP server', async () => {
  const { testServer } = await import('@osp/worker');
  await campaign([0, 24]);
  const server = { host: '127.0.0.1', smtpPort: mailPorts.smtp, imapPort: mailPorts.imap, user: 'demo@example.test', password: 'test-only-mail' };
  await fetch(`http://127.0.0.1:${mailPorts.web}/api/mail/purge`, { method: 'POST' });
  worker = await startWorker({ databaseUrl: urls.worker, valkeyUrl, queueName: 'demo-' + crypto.randomUUID(), pollMs: 50, syncMs: 200, mail: server });
  await expect.poll(async () => (await admin('SELECT outcome FROM outreach_attempts'))[0]?.outcome, { timeout: 10_000 }).toBe('sent');
  // The recipient answers, as a mail client would, to the address the message came from.
  const { createTransport } = createRequire(new URL('../../apps/worker/package.json', import.meta.url))('nodemailer') as typeof import('../../apps/worker/node_modules/@types/nodemailer/index.js');
  const draftId = (await admin('SELECT draft_id FROM outreach_attempts'))[0]?.draft_id;
  const theirs = testServer({ ...server, user: 'buyer@example.test' });
  const received = (await theirs.fetch(null)).mails;
  expect(received.map((mail) => mail.messageId)).toEqual([`<${draftId}@example.test>`]);
  const reply = createTransport({ host: server.host, port: server.smtpPort, secure: false, ignoreTLS: true });
  await reply.sendMail({ from: 'buyer@example.test', to: 'demo@example.test', subject: 'Re: DEMO', inReplyTo: `<${draftId}@example.test>`, text: 'Please do not contact me.' });
  await expect.poll(state, { timeout: 10_000 }).toBe('unsubscribed');
  expect((await admin('SELECT body FROM inbox_messages'))[0]?.body).toContain('do not contact me');
  // A delivery status report, as a mail server writes it.
  await reply.sendMail({
    from: 'mailer-daemon@mail.test', to: 'demo@example.test', subject: 'Undelivered',
    raw: ['From: mailer-daemon@mail.test', 'To: demo@example.test', 'Subject: Undelivered', 'Message-ID: <dsn-1@mail.test>', 'MIME-Version: 1.0',
      'Content-Type: multipart/report; report-type=delivery-status; boundary=b', '', '--b', 'Content-Type: text/plain', '', 'Could not deliver.', '--b',
      'Content-Type: message/delivery-status', '', 'Reporting-MTA: dns; mail.test', '', 'Final-Recipient: rfc822; buyer@example.test', 'Action: failed', 'Status: 5.1.1', '', '--b',
      'Content-Type: text/rfc822-headers', '', `Message-ID: <${draftId}@example.test>`, '', '--b--', ''].join('\r\n'),
    envelope: { from: 'mailer-daemon@mail.test', to: ['demo@example.test'] },
  });
  await expect.poll(async () => (await admin('SELECT verification FROM contacts WHERE id=$1', [contact]))[0]?.verification, { timeout: 10_000 }).toBe('bounced');
});

it('refuses a mail server that is not on a local network', async () => {
  const { testServer } = await import('@osp/worker');
  const outside = testServer({ host: '203.0.113.10', smtpPort: 25, imapPort: 143, user: 'x', password: 'y' });
  await expect(outside.fetch(null)).rejects.toThrow('local address');
  await expect(outside.send({ from: 'demo@example.test', to: 'buyer@example.test', subject: 's', body: 'b', headers: {}, idempotencyKey: 'x' })).rejects.toThrow('local address');
});

it('records hostile text instead of getting stuck on it', async () => {
  await campaign();
  const { sent, receive } = await start();
  await firstSent(sent);
  // Cut at the limit, the pair would leave half a character, which the database refuses.
  receive({ refs: ref(sent[0]!), subject: 'x'.repeat(499) + '😀', text: 'a\u0000b\ud800' });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
});

it('refuses a reply outside the sending window, also when it closes after the reply was queued (G15)', async () => {
  await campaign([0]);
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!) });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  const id = (await inbox())[0]!.id;
  expect((await post(`/conversations/${id}/resolve`, { action: 'release' })).status).toBe(201);
  const reply = { subject: 'DEMO', body: 'Here is the demo.' };
  // The first day's budget went on the campaign message.
  await admin("UPDATE outreach_attempts SET attempted_at=now()-interval '25 hours'");
  const close = () => admin("UPDATE sending_windows SET days = ARRAY[$1::int]", [(new Date().getUTCDay() % 7) + 1]);
  await worker!.close();
  expect((await post(`/conversations/${id}/send`, reply)).status).toBe(201);
  await close();
  const next = await start();
  await expect.poll(async () => (await admin("SELECT send_state, reason FROM inbox_messages WHERE direction = 'out' AND send_state IS NOT NULL"))[0], { timeout: 8000 }).toEqual({ send_state: 'blocked', reason: 'sending_window' });
  expect(next.sent).toEqual([]);
  const refused = await post(`/conversations/${id}/send`, reply);
  expect(refused.status).toBe(409);
  expect(refused.body.error.message).toContain('sending window');
});

it('takes what an AI task was given about a person when that person is erased (R-49)', async () => {
  await campaign([0]);
  const { sent, receive } = await start();
  await firstSent(sent);
  receive({ refs: ref(sent[0]!) });
  await expect.poll(state, { timeout: 8000 }).toBe('replied');
  const [{ id: provider }] = await admin("INSERT INTO ai_providers (id, workspace_id, kind, display_name, enabled, credential_version) VALUES (gen_random_uuid(), $1, 'runner', 'Runner', true, 0) RETURNING id", [a.workspaceId]) as [{ id: string }];
  const task = async (kind: string) => {
    const [{ id }] = await admin(`INSERT INTO ai_tasks (id,workspace_id,task,idempotency_key,request_hash,provider_id,provider_kind,model,no_history,created_by_id,state,completed_at)
      VALUES (gen_random_uuid(),$1,'syntheticTest',gen_random_uuid(),'x',$2,'runner','m',false,$3,'succeeded',now()) RETURNING id`, [a.workspaceId, provider, a.userId]) as [{ id: string }];
    await admin("INSERT INTO ai_task_payloads (task_id, workspace_id, kind, content) VALUES ($1, $2, $3, '{\"text\":\"DEMO reply text\"}')", [id, a.workspaceId, kind]);
    return id;
  };
  const about = await task('input');
  const other = await task('input');
  await admin("INSERT INTO inbox_proposals (task_id, workspace_id, conversation_id, kind, message_id) SELECT $1, $2, c.id, 'reply', gen_random_uuid() FROM conversations c", [about, a.workspaceId]);
  expect((await post(`/contacts/${contact}/erasure`)).status).toBe(204);
  expect((await admin('SELECT task_id FROM ai_task_payloads')).map((row) => row.task_id)).toEqual([other]);
});
