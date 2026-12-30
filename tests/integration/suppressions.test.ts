/** SF-12: the workspace blocklist and the check that intake uses. Synthetic addresses only. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { screen, suppressErased } from '@osp/api';
import { createClient, withContext, type Tx } from '@osp/database';
import { SUPPRESSION_KEY, urls } from './env.js';
import { Client, addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let b: Tenant;
let member: Client;
const db = createClient(urls.app);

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
  await db.$disconnect();
});

const base = (tenant: Tenant) => `/api/v1/workspaces/${tenant.workspaceId}/suppressions`;
const add = (kind: string, value: string, client: Client = a.owner) => client.request('POST', base(a), { kind, value });
const list = async (tenant: Tenant = a) => (await tenant.owner.request('GET', base(tenant))).body.items;
const inWorkspace = async <T>(fn: (tx: Tx) => Promise<T>, tenant: Tenant = a, email = a.email) => {
  const userId = (await admin<{ id: string }>('SELECT id FROM users WHERE email = $1', [tenant === a ? email : b.email]))[0]!.id;
  return withContext(db, { userId, workspaceId: tenant.workspaceId }, fn);
};
const check = (values: string[], tenant: Tenant = a, key: string | null = SUPPRESSION_KEY) =>
  inWorkspace((tx) => screen(tx, key ?? undefined, tenant.workspaceId, values), tenant);

describe('the blocklist', () => {
  it('stops an address however it is spelled, and nothing else', async () => {
    expect((await add('email', '  Ana.Müller@Exämple.test ')).status).toBe(201);
    const variants = [
      'ana.müller@exämple.test',
      'ANA.MÜLLER@EXÄMPLE.TEST',
      'ana.müller@exämple.test'.normalize('NFD'),
      'ａｎａ.müller@exämple.test',
      'ana.müller@xn--exmple-cua.test',
      'ana.müller@exämple.test.',
    ];
    expect(await check(variants)).toEqual(variants.map(() => 'blocked'));
    expect(await check(['ana.muller@exämple.test', 'ana.müller@example.test', 'no-at-sign', 'a@b', 'ana\u200b.müller@exämple.test'])).toEqual([
      'clear',
      'clear',
      'invalid',
      'invalid',
      'invalid',
    ]);
  });

  it('stops a domain, its subdomains and the addresses at them', async () => {
    expect((await add('domain', 'WWW.Blocked.Example.test.')).body.value).toBe('blocked.example.test');
    expect(await check(['x@blocked.example.test', 'x@mail.BLOCKED.example.test', 'blocked.example.test', 'shop.blocked.example.test'])).toEqual(
      ['blocked', 'blocked', 'blocked', 'blocked'],
    );
    expect(await check(['x@notblocked.example.test', 'example.test', 'x@blocked.example.test.other.test'])).toEqual(['clear', 'clear', 'clear']);
  });

  it('keeps one entry per spelling, and refuses what is not an address or domain', async () => {
    const first = await add('email', 'x@example.test');
    expect((await add('email', 'X@EXAMPLE.TEST')).body.id).toBe(first.body.id);
    for (const [kind, value] of [['email', 'example.test'], ['domain', 'x@example.test'], ['domain', 'test'], ['domain', 'exa mple.test'], ['phone', '1']]) {
      expect((await add(kind!, value!)).status, `${kind} ${value}`).toBe(422);
    }
    expect(await list()).toHaveLength(1);
  });

  it('belongs to one workspace, at the API and in the database', async () => {
    const entry = (await add('email', 'x@example.test')).body;
    expect(await list(b)).toEqual([]);
    expect(await check(['x@example.test'], b)).toEqual(['clear']);
    expect((await b.owner.request('GET', base(a))).status).toBe(404);
    expect((await b.owner.request('DELETE', `${base(b)}/${entry.id}`)).status).toBe(404);
    expect(await inWorkspace((tx) => tx.suppressionEntry.count(), b)).toBe(0);
    // The same address does not give the same hash in another workspace.
    await b.owner.request('POST', base(b), { kind: 'email', value: 'x@example.test' });
    expect((await admin('SELECT DISTINCT hash FROM suppression_entries'))).toHaveLength(2);
  });

  it('lets members add and only Owners and Admins remove, on the record and without the address', async () => {
    await add('email', 'x@example.test', member);
    const entry = (await list())[0]!;
    expect((await member.request('DELETE', `${base(a)}/${entry.id}`)).status).toBe(403);
    await expect(inWorkspace((tx) => tx.suppressionEntry.deleteMany({}), a, 'm@example.test')).resolves.toEqual({ count: 0 });
    expect((await a.owner.request('DELETE', `${base(a)}/${entry.id}`)).status).toBe(204);
    expect(await check(['x@example.test'])).toEqual(['clear']);
    const audit = await admin<{ action: string }>("SELECT * FROM audit_logs WHERE target_type = 'suppression' ORDER BY created_at");
    expect(audit.map((row) => row.action)).toEqual(['suppression.added', 'suppression.removed']);
    expect(JSON.stringify(audit)).not.toContain('x@example');
  });

  it('shows Members domains only, and nothing about an entry that already exists', async () => {
    const admin_ = (await addMember(app, a.owner, a.workspaceId, 'adm@example.test', 'admin')).client;
    await add('domain', 'blocked.example.test');
    await add('email', 'x@example.test');
    const seen = (await member.request('GET', base(a))).body;
    expect(seen).toEqual({ items: [{ kind: 'domain', value: 'blocked.example.test' }], nextCursor: null });
    // Listed or new, the answer is the same.
    for (const address of ['X@example.test', 'new@example.test']) {
      const answer = await add('email', address, member);
      expect([answer.status, answer.body]).toEqual([201, { kind: 'email', value: null }]);
    }
    expect((await add('domain', 'blocked.example.test', member)).body).toEqual({ kind: 'domain', value: 'blocked.example.test' });
    for (const client of [a.owner, admin_]) {
      expect((await client.request('GET', base(a))).body.items.map((entry: { value: string }) => entry.value)).toEqual(['blocked.example.test', 'x@example.test', 'new@example.test']);
    }
  });

  it('keeps what erasure left: no one removes it, at the API or in the database', async () => {
    const entry = (await add('email', 'x@example.test')).body;
    await inWorkspace((tx) => suppressErased(tx, SUPPRESSION_KEY, a.workspaceId, a.userId, 'x@example.test'));
    const refused = await a.owner.request('DELETE', `${base(a)}/${entry.id}`);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'erasure_entry']);
    await expect(inWorkspace((tx) => tx.suppressionEntry.deleteMany({}))).resolves.toEqual({ count: 0 });
    expect(await check(['x@example.test'])).toEqual(['blocked']);
  });

  it('survives erasure as a keyed hash, so a later intake is still stopped', async () => {
    await add('email', 'listed@example.test');
    await inWorkspace(async (tx) => {
      for (const address of ['Listed@example.test', 'erased@example.test']) await suppressErased(tx, SUPPRESSION_KEY, a.workspaceId, a.userId, address);
    });
    expect((await list()).map((entry: { value: string | null }) => entry.value)).toEqual([null, null]);
    expect(JSON.stringify(await admin('SELECT * FROM suppression_entries'))).not.toMatch(/listed|erased@/);
    expect(await check(['LISTED@example.test', 'erased@example.test'])).toEqual(['blocked', 'blocked']);
    // Adding it again by hand does not bring the address back.
    expect((await add('email', 'erased@example.test')).body.value).toBe(null);
  });
});

describe('without the right key', () => {
  let other: App | undefined;
  afterEach(async () => {
    await other?.close();
    other = undefined;
  });

  it('refuses to check rather than let an entry through', async () => {
    await add('email', 'x@example.test');
    await expect(check(['x@example.test'], a, null)).rejects.toMatchObject({ code: 'blocklist_unavailable' });
    await expect(check(['x@example.test'], a, 'another-synthetic-key-of-32-characters')).rejects.toMatchObject({ code: 'blocklist_unavailable' });
  });

  it('accepts no entry, and does not start with a short key', async () => {
    other = await startApp(false, [], undefined, undefined, false, null);
    const owner = new Client(other.url);
    await owner.signIn(a.email);
    expect((await owner.request('POST', base(a), { kind: 'email', value: 'x@example.test' })).body.error.code).toBe('blocklist_unavailable');
    await expect(startApp(false, [], undefined, undefined, false, 'short')).rejects.toThrow(/SUPPRESSION_HASH_KEY/);
  });
});
