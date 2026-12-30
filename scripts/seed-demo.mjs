// A demo workspace with synthetic records, marked DEMO, for looking around a fresh installation. It sends nothing and
// contacts nothing outside it. Usage: DEMO_EMAIL=<owner> DEMO_PASSWORD=<password> node scripts/seed-demo.mjs <origin>
const origin = process.argv[2];
const { DEMO_EMAIL: email, DEMO_PASSWORD: password } = process.env;
if (!origin || !email || !password) {
  console.error('usage: DEMO_EMAIL=... DEMO_PASSWORD=... node scripts/seed-demo.mjs <origin>');
  process.exit(2);
}
let cookie = '';
async function api(method, path, body) {
  const response = await fetch(origin + path, {
    method,
    headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  const set = response.headers.getSetCookie();
  if (set.length) cookie = set.map((one) => one.split(';')[0]).join('; ');
  const text = await response.text();
  const answer = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${answer?.error?.code ?? ''}`);
  return answer;
}

await api('POST', '/api/auth/sign-in/email', { email, password });
const workspace = await api('POST', '/api/v1/workspaces', { name: 'DEMO workspace' });
const base = `/api/v1/workspaces/${workspace.id}`;
const source = await api('POST', `${base}/sources`, { name: 'DEMO list', kind: 'manual' });
for (const [address, firstName, jobTitle] of [['ada@example.test', 'DEMO Ada', 'Procurement lead'], ['grace@example.test', 'DEMO Grace', 'Operations manager'], ['alan@example.test', 'DEMO Alan', 'Managing director']]) {
  await api('POST', `${base}/contacts`, { sourceId: source.id, basis: 'legitimate_interests', email: address, firstName, jobTitle });
}
await api('POST', `${base}/suppressions`, { kind: 'domain', value: 'blocked.example.test' });
await api('POST', `${base}/agents`, { name: 'DEMO agent' });
console.log('Made "DEMO workspace". Choose it in the workspace menu.');
