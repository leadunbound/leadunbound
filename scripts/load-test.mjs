// G12: one busy account must not starve another, measured with realistic volumes. Run against a disposable stack:
//   COMPOSE_PROJECT_NAME=osp-loadtest docker compose up -d --build --wait && node scripts/load-test.mjs
// It creates synthetic accounts and records and leaves them there. Sends nothing.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';

if (!/rehears|test/.test(process.env.COMPOSE_PROJECT_NAME ?? '')) {
  console.error('Refused: COMPOSE_PROJECT_NAME must name a disposable project (containing "rehears" or "test").');
  process.exit(2);
}
const origin = /^APP_URL=(.*)$/m.exec(readFileSync('.env', 'utf8'))[1];
const CONTACTS = Number(process.env.LOAD_CONTACTS ?? 10_000);
const SIGNALS = Number(process.env.LOAD_SIGNALS ?? 10_000);
const BUSY = Number(process.env.LOAD_CONCURRENCY ?? 40);
const SECONDS = Number(process.env.LOAD_SECONDS ?? 60);
/** What the second account is owed while the first is busy. */
const LIMIT_P95_MS = 2000;

const compose = (args, input) => execFileSync('docker', ['compose', ...args], { input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).toString();
const sql = (statement) => compose(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'osp', '-v', 'ON_ERROR_STOP=1', '-tAc', statement]).trim();

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const response = await fetch(origin + path, {
      method,
      headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body && JSON.stringify(body),
    });
    const set = response.headers.getSetCookie();
    if (set.length) cookie = set.map((one) => one.split(';')[0]).join('; ');
    const text = await response.text();
    return { status: response.status, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
  };
}
const must = (answer, status, what) => {
  if (answer.status !== status) throw new Error(`${what}: ${answer.status}`);
  return answer.body;
};

const password = 'load-test-only-password';
const busy = client();
const quiet = client();
const token = compose(['exec', '-T', 'api', 'node', 'apps/api/dist/bootstrap-token.js']).split('\n')[2].trim().split(/\s+/)[0];
must(await busy('POST', '/api/v1/setup', { token, email: 'busy@example.test', name: 'DEMO busy', password, workspaceName: 'DEMO busy' }), 201, 'setup');
must(await busy('POST', '/api/auth/sign-in/email', { email: 'busy@example.test', password }), 200, 'sign in');
const workspace = sql('SELECT id FROM workspaces');
const invite = must(await busy('POST', `/api/v1/workspaces/${workspace}/invitations`, { email: 'quiet@example.test', role: 'admin' }), 201, 'invite');
must(await quiet('POST', '/api/v1/invitations/accept', { token: invite.token, name: 'DEMO quiet', password }), 201, 'accept');
must(await quiet('POST', '/api/auth/sign-in/email', { email: 'quiet@example.test', password }), 200, 'sign in');
// The quiet account reads another workspace, so that what is measured is its share of the server, not one lock.
const other = must(await busy('POST', '/api/v1/workspaces', { name: 'DEMO second' }), 201, 'second workspace').id;
const second = must(await busy('POST', `/api/v1/workspaces/${other}/invitations`, { email: 'quiet@example.test', role: 'admin' }), 201, 'invite to second');
must(await quiet('POST', '/api/v1/invitations/accept', { token: second.token }), 201, 'join second');

sql(`INSERT INTO contacts (id, workspace_id, email, email_key, first_origin, collected_at, verification)
  SELECT gen_random_uuid(), '${workspace}', 'load' || n || '@example.test', 'load' || n || '@example.test', 'manual', now(), 'unverified' FROM generate_series(1, ${CONTACTS}) n`);
sql(`INSERT INTO signals (id, workspace_id, first_origin, title, url, content_hash, retrieved_at, dated_at)
  SELECT gen_random_uuid(), '${workspace}', 'manual', 'DEMO load signal ' || n, 'https://example.test/' || n, md5(n::text), now(), now() FROM generate_series(1, ${SIGNALS}) n`);

const reads = [`/api/v1/workspaces/${workspace}/contacts`, `/api/v1/workspaces/${workspace}/signals`, `/api/v1/workspaces/${workspace}/signals?sort=priority`, `/api/v1/workspaces/${workspace}/activity`];
for (const path of reads) must(await busy('GET', path), 200, path);
const probe = `/api/v1/workspaces/${other}/lists`;

async function measure(seconds, load) {
  const end = Date.now() + seconds * 1000;
  const statuses = {};
  const workers = Array.from({ length: load }, async (_, i) => {
    for (let n = i; Date.now() < end; n++) {
      const { status } = await busy('GET', reads[n % reads.length]);
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
  });
  const waits = [];
  const failures = [];
  while (Date.now() < end) {
    const started = Date.now();
    const { status } = await quiet('GET', probe);
    waits.push(Date.now() - started);
    if (status !== 200) failures.push(status);
    await new Promise((done) => setTimeout(done, 200));
  }
  await Promise.all(workers);
  waits.sort((a, b) => a - b);
  const at = (share) => waits[Math.min(waits.length - 1, Math.floor(waits.length * share))];
  return { busyRequests: statuses, probe: { requests: waits.length, failed: failures.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: waits.at(-1) } };
}

const idle = await measure(10, 0);
const loaded = await measure(SECONDS, BUSY);
const passed = loaded.probe.failed === 0 && loaded.probe.p95Ms <= LIMIT_P95_MS;
console.log(JSON.stringify({ takenAt: new Date().toISOString(), host: { cpus: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) }, contacts: CONTACTS, signals: SIGNALS, concurrency: BUSY, seconds: SECONDS, limitP95Ms: LIMIT_P95_MS, idle, loaded, passed }, null, 2));
process.exitCode = passed ? 0 : 1;
