// G8 rehearsal of docs/BACKUP-RESTORE.md on a fresh, disposable stack with synthetic data. It DESTROYS that stack's
// database. Run `docker compose up -d --build --wait` first, with COMPOSE_PROJECT_NAME naming the disposable project.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

if (!/rehears|test/.test(process.env.COMPOSE_PROJECT_NAME ?? '')) {
  console.error('Refused: COMPOSE_PROJECT_NAME must name a disposable project (containing "rehears" or "test").');
  process.exit(2);
}
const origin = /^APP_URL=(.*)$/m.exec(readFileSync('.env', 'utf8'))[1];
const compose = (args, input) => execFileSync('docker', ['compose', ...args], { input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
const sql = (statement) => compose(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'osp', '-tAc', statement]).toString().trim();
const check = (what, ok) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok: ${what}`);
};

let cookie = '';
async function api(method, path, body) {
  const request = () => fetch(origin + path, {
    method,
    headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  // A connection kept from before the restart is closed by then: one more try, on a new one.
  const response = await request().catch(request);
  const set = response.headers.getSetCookie();
  if (set.length) cookie = set.map((one) => one.split(';')[0]).join('; ');
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const email = 'owner@example.test';
const password = 'rehearsal-only-password';
const changed = 'rehearsal-changed-password';
const token = compose(['exec', '-T', 'api', 'node', 'apps/api/dist/bootstrap-token.js']).toString().split('\n')[2].trim().split(/\s+/)[0];
check('first owner set up', (await api('POST', '/api/v1/setup', { token, email, name: 'DEMO Owner', password, workspaceName: 'DEMO' })).status === 201);
check('signed in', (await api('POST', '/api/auth/sign-in/email', { email, password })).status === 200);
const workspace = sql('SELECT id FROM workspaces');
const base = `/api/v1/workspaces/${workspace}`;
const source = (await api('POST', `${base}/sources`, { name: 'DEMO intake', kind: 'manual' })).body.id;
const person = async (address) => (await api('POST', `${base}/contacts`, { sourceId: source, basis: 'legitimate_interests', email: address, country: 'DE' })).body.id;
const stays = await person('stays@example.test');
const erased = await person('erased@example.test');
check('two synthetic contacts stored', !!stays && !!erased);

// What will be withdrawn after the backup: a member, a workspace, a permission and a password.
const removed = 'removed@example.test';
const invitation = await api('POST', `${base}/invitations`, { email: removed, role: 'admin' });
check('a second member joins', (await api('POST', '/api/v1/invitations/accept', { token: invitation.body.token, name: 'DEMO Member', password })).status < 300);
const member = sql(`SELECT id FROM users WHERE email = '${removed}'`);
const doomed = (await api('POST', '/api/v1/workspaces', { name: 'DEMO second' })).body.id;
check('a second workspace exists', !!doomed);
const policy = { jurisdiction: 'DE', channel: 'email', permittedBases: ['legitimate_interests'], consentEvidenceRequired: false, legalReviewer: 'Synthetic Reviewer', reviewedOn: '2026-12-01' };
check('a synthetic policy is stored', (await api('POST', `${base}/eligibility-policies`, policy)).status < 300);
const permissions = `${base}/contacts/${stays}/permissions`;
const permission = await api('POST', permissions, { channel: 'email', basis: 'legitimate_interests', evidenceRefs: ['DEMO'] });
check('a permission is recorded', permission.status < 300);

const backup = compose(['exec', '-T', 'postgres', 'pg_dump', '-U', 'postgres', '-Fc', 'osp']);
check(`backup taken (${backup.length} bytes)`, backup.length > 10_000);

check('erased after the backup', (await api('POST', `${base}/contacts/${erased}/erasure`)).status === 204);
check('member removed after the backup', (await api('DELETE', `${base}/members/${member}`)).status === 204);
compose(['run', '--rm', '-T', 'migrate', 'node', 'packages/database/dist/purge-workspace.js', '--workspace', doomed, '--operator', 'drill', '--reason', 'DEMO erasure', '--confirm', 'DEMO second']);
check('workspace purged after the backup', (await api('GET', `/api/v1/workspaces/${doomed}`)).status === 404);
check('permission withdrawn after the backup', (await api('POST', `${permissions}/${permission.body.id}/withdraw`)).status === 200);
check('password changed after the backup', (await api('POST', '/api/v1/me/password', { current: password, password: changed })).status === 204);
const ledger = compose(['run', '--rm', '-T', 'migrate', 'node', 'packages/database/dist/restore.js', 'ledger']);
check('ledger holds no address', !ledger.toString().includes('@example.test'));

// Restore, as the guide says.
compose(['stop', 'edge', 'web', 'api', 'worker']);
compose(['exec', '-T', 'postgres', 'sh', '-c', 'dropdb -U postgres --force osp && createdb -U postgres osp']);
compose(['exec', '-T', 'postgres', 'pg_restore', '-U', 'postgres', '-d', 'osp', '--exit-on-error'], backup);
compose(['exec', '-T', 'valkey', 'sh', '-c', 'valkey-cli -a "$VALKEY_PASSWORD" --no-auth-warning flushall']);
compose(['run', '--rm', '-T', 'migrate']);
check('the backup brought the erased contact back', sql(`SELECT count(*) FROM contacts WHERE id = '${erased}'`) === '1');
const reconcile = ['run', '--rm', '-T', 'migrate', 'node', 'packages/database/dist/restore.js', 'reconcile', '--ledger', '-', '--operator', 'rehearsal', '--reason', 'G8 rehearsal'];
compose(reconcile, ledger);
check('a dry run changes nothing', sql(`SELECT count(*) FROM contacts WHERE id = '${erased}'`) === '1');
compose([...reconcile, '--confirm', '--accept-lost-after', JSON.parse(ledger).takenAt], ledger);
check('the erasure holds after reconciling', sql(`SELECT count(*) FROM contacts WHERE id = '${erased}'`) === '0');
check('the blocklist entry is back', sql('SELECT count(*) FROM suppression_entries') === '1');
check('every session ended', sql('SELECT count(*) FROM sessions') === '0');
check('the removed member stays removed', sql(`SELECT count(*) FROM memberships WHERE user_id = '${member}'`) === '0');
check('the deleted workspace stays deleted', sql(`SELECT count(*) FROM workspaces WHERE id = '${doomed}'`) === '0');
check('no permission from the backup counts', sql('SELECT count(*) FROM contact_permissions WHERE voided_at IS NULL AND withdrawn_at IS NULL') === '0');
compose(['up', '-d', '--no-build', '--wait']);
cookie = '';
await fetch(origin).catch(() => {});
check('the replaced password does not work', (await api('POST', '/api/auth/sign-in/email', { email, password })).status === 401);
check('the owner signs in with the new password', (await api('POST', '/api/auth/sign-in/email', { email, password: changed })).status === 200);
check('the other contact is there', (await api('GET', `${base}/contacts/${stays}`)).status === 200);
check('the erased address cannot be taken in again', (await api('POST', `${base}/contacts`, { sourceId: source, basis: 'legitimate_interests', email: 'erased@example.test' })).status !== 201);
console.log('Restore rehearsal passed.');
