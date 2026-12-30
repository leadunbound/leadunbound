/**
 * DEMO synthetic G8: a restored backup must not undo what was withdrawn or erased after it. Each test makes the
 * change, takes the ledger, puts the database back to what the backup held, and reconciles.
 */
import { ledger, reconcile, type Ledger } from '@osp/database/restore';
import { purgeWorkspace } from '@osp/database/purge-workspace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, admin, createTenantB, PASSWORD, reset, setupOwner, startApp, Client, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  await createTenantB(app);
});

const path = (tenant: Tenant = a) => `/api/v1/workspaces/${tenant.workspaceId}`;
const call = (method: string, route: string, body?: unknown) => a.owner.request(method, path() + route, body);
const run = (taken: Ledger | null) => reconcile(urls.migrator, { ledger: taken, operator: 'drill', reason: 'restore test', confirm: true, acceptLostAfter: taken?.takenAt ?? 'backup' });
/** Through JSON, as the file the operator keeps. */
const take = async () => JSON.parse(JSON.stringify(await ledger(urls.migrator))) as Ledger;
const userId = async (email: string) => (await admin<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]))[0]!.id;
const roles = async (workspace = a.workspaceId) =>
  (await admin<{ email: string; role: string }>('SELECT u.email, m.role::text FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 ORDER BY 1', [workspace]))
    .map((row) => `${row.email}:${row.role}`);

describe('access taken away since the backup', () => {
  it('stays taken away: a removed member does not return and a demoted one is not promoted again', async () => {
    await addMember(app, a.owner, a.workspaceId, 'gone@example.test', 'member');
    await addMember(app, a.owner, a.workspaceId, 'demoted@example.test', 'admin');
    await addMember(app, a.owner, a.workspaceId, 'stays@example.test', 'member');
    const [gone, demoted] = [await userId('gone@example.test'), await userId('demoted@example.test')];
    const backup = await admin('SELECT * FROM memberships WHERE user_id = ANY($1)', [[gone, demoted]]);
    expect((await call('DELETE', `/members/${gone}`)).status).toBe(204);
    expect((await call('PATCH', `/members/${demoted}`, { role: 'member' })).status).toBe(200);
    const taken = await take();
    await admin('DELETE FROM memberships WHERE user_id = ANY($1)', [[gone, demoted]]);
    for (const row of backup) await admin('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)', [row.workspace_id, row.user_id, row.role, row.created_at]);
    expect(await roles()).toContain('gone@example.test:member');

    const result = await run(taken);
    expect(await roles()).toEqual(['demoted@example.test:member', 'owner-a@example.test:owner', 'stays@example.test:member']);
    expect(result.memberships).toEqual({ removed: 1, demoted: 1, keptOwners: [] });
  });

  it('never raises a role, and never leaves a workspace without an owner', async () => {
    await addMember(app, a.owner, a.workspaceId, 'raised@example.test', 'member');
    const taken = await take();
    const raised = taken.memberships.find((row) => row.role === 'member')!;
    raised.role = 'owner';
    // The ledger's only owner of A is someone the backup does not have.
    taken.memberships = taken.memberships.filter((row) => row.user_id !== a.userId);
    const result = await run(taken);
    expect(await roles()).toEqual(['owner-a@example.test:owner', 'raised@example.test:member']);
    expect(result.memberships.keptOwners).toEqual([{ workspaceId: a.workspaceId, email: a.email }]);
  });

  it('removes a workspace deleted since the backup, with its records, and keeps the others', async () => {
    const made = await a.owner.request('POST', '/api/v1/workspaces', { name: 'Doomed' });
    const doomed = made.body.id as string;
    await a.owner.request('POST', `/api/v1/workspaces/${doomed}/sources`, { name: 'Intake', kind: 'manual' });
    const source = (await admin('SELECT id FROM signal_sources'))[0]!.id;
    await a.owner.request('POST', `/api/v1/workspaces/${doomed}/contacts`, { sourceId: source, basis: 'legitimate_interests', email: 'person@example.test' });
    const [workspace] = await admin('SELECT * FROM workspaces WHERE id = $1', [doomed]);
    const before = await take();
    await purgeWorkspace(urls.migrator, { workspaceId: doomed, operator: 'drill', reason: 'DEMO erasure', confirm: 'Doomed' });
    const after = await take();
    await admin('INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ($1, $2, $3, $4)', [workspace!.id, workspace!.name, workspace!.created_at, workspace!.updated_at]);
    await admin("INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [doomed, a.userId]);
    await admin("INSERT INTO ai_settings (workspace_id) VALUES ($1)", [doomed]);

    // A ledger older than the deletion says nothing about it.
    expect((await run(before)).deletedWorkspaces).toEqual([]);
    expect((await run(after)).deletedWorkspaces).toEqual([{ id: doomed, name: 'Doomed' }]);
    expect(await admin('SELECT name FROM workspaces ORDER BY name')).toEqual([{ name: 'Tenant A' }, { name: 'Tenant B' }]);
    expect(await admin('SELECT 1 FROM contacts')).toEqual([]);
  });

  it('keeps a password changed since the backup, so that the old one does not work again', async () => {
    const NEW = 'another-long-passphrase';
    const [old] = await admin('SELECT password, updated_at FROM accounts WHERE user_id = $1', [a.userId]);
    expect((await a.owner.request('POST', '/api/v1/me/password', { current: PASSWORD, password: NEW })).status).toBe(204);
    const taken = await take();
    // Only accounts that changed theirs are in the ledger.
    expect(taken.passwords.map((row) => row.user_id)).toEqual([a.userId]);
    await admin('UPDATE accounts SET password = $2, updated_at = $3 WHERE user_id = $1', [a.userId, old!.password, old!.updated_at]);

    expect((await run(taken)).passwords).toBe(1);
    expect((await new Client(app.url).signIn(a.email)).status).not.toBe(200);
    expect((await new Client(app.url).signIn(a.email, NEW)).status).toBe(200);
  });

  it('keeps shortened retention periods and “local only”, and turns sources off', async () => {
    await admin('INSERT INTO retention_settings (workspace_id, contact_months, signal_days) VALUES ($1, 3, 100)', [a.workspaceId]);
    await admin('INSERT INTO ai_settings (workspace_id, local_only) VALUES ($1, true)', [a.workspaceId]);
    const taken = await take();
    await admin('UPDATE retention_settings SET contact_months = 12, signal_days = 180');
    await admin('UPDATE ai_settings SET local_only = false');
    await admin("INSERT INTO signal_sources (id, workspace_id, kind, name, enabled) VALUES (gen_random_uuid(), $1, 'webhook', 'DEMO hook', true)", [a.workspaceId]);
    await run(taken);
    expect(await admin('SELECT contact_months, signal_days FROM retention_settings')).toEqual([{ contact_months: 3, signal_days: 100 }]);
    expect(await admin('SELECT local_only FROM ai_settings')).toEqual([{ local_only: true }]);
    expect(await admin('SELECT enabled FROM signal_sources')).toEqual([{ enabled: false }]);
  });
});

describe('records deleted since the backup', () => {
  it('stay deleted: signals, companies and sources with what only they reported', async () => {
    const source = async (name: string) => (await call('POST', '/sources', { name, kind: 'manual' })).body.id as string;
    const signal = async (sourceId: string, title: string) =>
      (await call('POST', '/signals', { sourceId, title, url: `https://example.test/${title}`, excerpt: `DEMO ${title}` })).body.id as string;
    const [kept, dropped] = [await source('Kept'), await source('Dropped')];
    const deleted = await signal(kept, 'deleted');
    await signal(dropped, 'only');
    await signal(kept, 'other');
    const tables = ['signal_sources', 'signals', 'signal_sightings', 'companies'] as const;
    const company = (await admin<{ id: string }>("INSERT INTO companies (id, workspace_id, first_origin, name, name_key) VALUES (gen_random_uuid(), $1, 'manual', 'DEMO Co', 'demo co') RETURNING id", [a.workspaceId]))[0]!.id;
    const backup = Object.fromEntries(await Promise.all(tables.map(async (table) => [table, await admin(`SELECT row_to_json(t) AS row FROM ${table} t`)] as const)));
    expect((await call('DELETE', `/signals/${deleted}`)).status).toBe(204);
    expect((await call('DELETE', `/companies/${company}`)).status).toBe(204);
    expect((await call('DELETE', `/sources/${dropped}?confirmation=delete`)).status).toBeLessThan(300);
    const taken = await take();
    for (const table of tables) {
      for (const { row } of backup[table]!) await admin(`INSERT INTO ${table} SELECT * FROM json_populate_record(NULL::${table}, $1) ON CONFLICT DO NOTHING`, [JSON.stringify(row)]);
    }
    expect(await admin('SELECT 1 FROM signals')).toHaveLength(3);

    await run(taken);
    expect((await admin('SELECT title FROM signals')).map((row) => row.title)).toEqual(['other']);
    expect(await admin('SELECT 1 FROM companies WHERE id = $1', [company])).toEqual([]);
    expect((await admin('SELECT name FROM signal_sources')).map((row) => row.name)).toEqual(['Kept']);
  });

  it('refuses a ledger it cannot read in full', async () => {
    const taken = await take();
    const older: Partial<Ledger> = { ...taken };
    delete older.memberships;
    await expect(run(older as Ledger)).rejects.toThrow('ledger');
    expect(await admin("SELECT 1 FROM operator_audit")).toEqual([]);
  });
});
