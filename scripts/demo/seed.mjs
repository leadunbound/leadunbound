// DEMO ONLY: fills a fresh demo installation with synthetic records through the public API. Every address is under
// example.test. Needs SETUP_TOKEN and DEMO_PASSWORD. Run by scripts/demo/demo.sh.
import { randomUUID } from 'node:crypto';

const origin = process.argv[2];
const { SETUP_TOKEN: token, DEMO_PASSWORD: password } = process.env;
if (!origin || !token || !password) throw new Error('usage: SETUP_TOKEN=... DEMO_PASSWORD=... node seed.mjs <origin>');

function client() {
  let cookie = '';
  const api = async (method, path, body, headers = {}) => {
    for (;;) {
      const response = await fetch(origin + path, {
        method,
        headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
        body: body && JSON.stringify(body),
      });
      // The installation limits writes a minute; wait it out.
      if (response.status === 429) { await new Promise((done) => setTimeout(done, 15_000)); continue; }
      const set = response.headers.getSetCookie();
      if (set.length) cookie = set.map((one) => one.split(';')[0]).join('; ');
      const text = await response.text();
      const answer = text ? JSON.parse(text) : null;
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(answer?.error)}`);
      return answer;
    }
  };
  return api;
}
const signIn = (api, email) => api('POST', '/api/auth/sign-in/email', { email, password });

const owner = client();
const { workspaceId } = await owner('POST', '/api/v1/setup', { token, email: 'owner@example.test', name: 'DEMO Owner', password, workspaceName: 'DEMO workspace' });
await signIn(owner, 'owner@example.test');
const base = `/api/v1/workspaces/${workspaceId}`;
const invite = async (path, email, role) =>
  (await owner('POST', `${path}/invitations`, { email, role, ...(role === 'owner' ? { password } : {}) })).token;
const join = async (path, email, role, name) => client()('POST', '/api/v1/invitations/accept', { token: await invite(path, email, role), name, password });

await join(base, 'co-owner@example.test', 'owner', 'DEMO Co-owner');
await join(base, 'member@example.test', 'member', 'DEMO Member');
// A second workspace to try deletion on. The co-owner already has an account, so accepts signed in.
const sandbox = await owner('POST', '/api/v1/workspaces', { name: 'DEMO sandbox' });
const coOwner = client();
await signIn(coOwner, 'co-owner@example.test');
await coOwner('POST', '/api/v1/invitations/accept', { token: await invite(`/api/v1/workspaces/${sandbox.id}`, 'co-owner@example.test', 'owner') });

await owner('PATCH', `${base}/business-profile`, { add: [
  { kind: 'offering', content: 'DEMO: Synthetic Pumps sells industrial water pumps to utilities.' },
  { kind: 'context', content: 'DEMO: every record in this workspace is invented.' },
] });
const source = await owner('POST', `${base}/sources`, { name: 'DEMO list', kind: 'manual' });
const today = new Date().toISOString().slice(0, 10);
const companies = {};
for (const [name, title, excerpt] of [
  ['DEMO Water Works', 'DEMO tender for replacement pumps', 'A synthetic utility will replace twelve pumps next year.'],
  ['DEMO River Utility', 'DEMO network expansion announced', 'A synthetic utility plans two new pumping stations.'],
  ['DEMO Lake Services', 'DEMO hiring a maintenance planner', 'A synthetic utility is hiring for pump maintenance.'],
]) {
  const signal = await owner('POST', `${base}/signals`, { sourceId: source.id, title, excerpt, country: 'DE', eventDate: today, url: `https://news.example.test/${encodeURIComponent(title)}` });
  const converted = await owner('POST', `${base}/signals/${signal.id}/convert`, { name, country: 'DE' });
  companies[name] = converted.companyId ?? converted.company?.id ?? converted.id;
}
const contacts = {};
for (const [email, firstName, lastName, jobTitle, company] of [
  ['review@example.test', 'Rita', 'DEMO', 'Operations manager', 'DEMO Water Works'],
  ['buyer@example.test', 'Boris', 'DEMO', 'Procurement lead', 'DEMO River Utility'],
  ['ada@example.test', 'Ada', 'DEMO', 'Operations manager', 'DEMO Lake Services'],
]) {
  contacts[email] = (await owner('POST', `${base}/contacts`, { sourceId: source.id, basis: 'legitimate_interests', email, firstName, lastName, jobTitle, country: 'DE', companyId: companies[company] })).id;
}
await owner('POST', `${base}/eligibility-policies`, { jurisdiction: 'DE', channel: 'email', permittedBases: ['legitimate_interests'], consentEvidenceRequired: false, legalReviewer: 'DEMO reviewer (not a legal review)', reviewedOn: today });
for (const email of ['review@example.test', 'buyer@example.test']) {
  await owner('POST', `${base}/contacts/${contacts[email]}/permissions`, { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO only'] });
}
await owner('POST', `${base}/suppressions`, { kind: 'domain', value: 'blocked.example.test' });

const provider = await owner('POST', `${base}/providers`, { kind: 'openai_compatible', displayName: 'DEMO stand-in (not a real AI)', endpointName: 'demo-ai' }, { 'idempotency-key': randomUUID() });
await owner('PATCH', `${base}/providers/${provider.id}`, { enabled: true, acknowledgeDestination: 'local' });
await owner('PUT', `${base}/ai/routes/default`, { providerId: provider.id, model: 'demo' });

const icp = await owner('POST', `${base}/icps`, { name: 'DEMO German utilities', criteria: { titles: ['Operations manager'], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } });
const agent = await owner('POST', `${base}/agents`, { name: 'DEMO agent', objective: 'Find synthetic utilities buying pumps', icpId: icp.id, sources: [{ sourceId: source.id }] });

// A test mailbox and a window open at any hour, so that sending can be tried now. A real workspace starts with
// Monday to Friday, 09:00 to 17:00.
await owner('POST', `${base}/mailbox`, { connected: true, fixture: 'pass', dailyLimit: 3 });
await owner('PUT', `${base}/sending-window`, { timezone: 'Europe/Athens', days: [1, 2, 3, 4, 5, 6, 7], opens: '00:00', closes: '24:00' });
const campaign = await owner('POST', `${base}/campaigns`, { agentId: agent.id, goal: 'DEMO pilot', tone: 'Friendly', language: 'en', delays: [0], budget: 3 });
await owner('POST', `${base}/campaigns/${campaign.id}/drafts`, { contactId: contacts['review@example.test'], step: 1, subject: 'DEMO invitation', body: 'Would a short demonstration help?' });
console.log('Seeded.');
