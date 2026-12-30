import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCredentialPrivateKey, openCredential } from '../../packages/shared/src/credential-envelope.js';
import { APP_URL, CREDENTIAL_KEYS, urls } from './env.js';
import { Client, addMember, admin, createTenantB, reset, setupOwner, startApp, type App, type Tenant } from './helpers.js';

const privateKey = loadCredentialPrivateKey(CREDENTIAL_KEYS.privateKey);
const KEY = 'sk-synthetic-AAAAAAAAAAAAAAAAAAAA-wxyz';

let app: App;
let a: Tenant;
let b: Tenant;
let manager: Awaited<ReturnType<typeof addMember>>;
let member: Awaited<ReturnType<typeof addMember>>;

beforeAll(async () => { app = await startApp(); });
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  b = await createTenantB(app);
  manager = await addMember(app, a.owner, a.workspaceId, 'ad@example.test', 'admin');
  member = await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member');
});
afterAll(async () => { await app.close(); });

const providers = (workspaceId = a.workspaceId) => `/api/v1/workspaces/${workspaceId}/providers`;
const credential = (providerId: string, workspaceId = a.workspaceId) => `${providers(workspaceId)}/${providerId}/credential`;

const post = (client: Client, body: unknown, workspaceId = a.workspaceId, key: string = crypto.randomUUID()) =>
  client.request('POST', providers(workspaceId), body, { 'idempotency-key': key });
const put = (client: Client, id: string, version: number, apiKey = KEY, workspaceId = a.workspaceId) =>
  client.request('PUT', credential(id, workspaceId), { apiKey, version });
const revoke = (client: Client, id: string, version: number) => client.request('DELETE', `${credential(id)}?version=${version}`);

async function create(client = a.owner, kind = 'openai', workspaceId = a.workspaceId) {
  const response = await post(client, { kind, displayName: 'Synthetic' }, workspaceId);
  expect(response.status).toBe(201);
  return response.body.id as string;
}

const rows = () =>
  admin<{ id: string; workspace_id: string; provider_id: string; version: number; hint: string | null; ciphertext: Buffer; wrapped_key: Buffer; key_id: string; algorithm: string }>(
    'SELECT * FROM ai_credentials ORDER BY created_at',
  );
const provider = async (id: string) =>
  (await admin<{ enabled: boolean; validated_live_at: Date | null; credential_version: number }>('SELECT * FROM ai_providers WHERE id = $1', [id]))[0]!;
const actions = async () =>
  (await admin<{ action: string }>("SELECT action FROM audit_logs WHERE action LIKE 'ai\\_%' ORDER BY created_at, action")).map((row) => row.action);
const decrypt = (row: Awaited<ReturnType<typeof rows>>[number]) =>
  openCredential([privateKey], { workspaceId: row.workspace_id, providerId: row.provider_id, credentialId: row.id, version: row.version }, {
    ciphertext: row.ciphertext, wrappedKey: row.wrapped_key, keyId: row.key_id, algorithm: row.algorithm,
  });

async function everyStoredValue() {
  const tables = await admin<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  const dumps = await Promise.all(tables.map(({ tablename }) => admin(`SELECT t::text AS row FROM "${tablename}" t`)));
  return JSON.stringify(dumps);
}

describe('storing a provider key', () => {
  it('creates a disabled provider, encrypts the key and returns only its last four characters', async () => {
    const id = await create();
    expect(await provider(id)).toMatchObject({ enabled: false, validated_live_at: null, credential_version: 0 });
    const response = await put(a.owner, id, 0);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ providerId: id, version: 1, lastFour: 'wxyz', createdAt: expect.any(String) });
    const [row] = await rows();
    expect(row).toMatchObject({ version: 1, hint: 'wxyz', algorithm: 'rsa-oaep-256+aes-256-gcm' });
    expect(decrypt(row!)).toBe(KEY);
    expect(await actions()).toEqual(['ai_provider.created', 'ai_credential.set']);
  });

  it('replaces a key under a new version and leaves no earlier ciphertext', async () => {
    const id = await create();
    await put(a.owner, id, 0);
    await admin('UPDATE ai_providers SET validated_live_at = now() WHERE id = $1', [id]);
    const second = 'sk-synthetic-BBBBBBBBBBBBBBBBBBBB-9876';
    const response = await put(manager.client, id, 1, second);
    expect(response.body).toMatchObject({ version: 2, lastFour: '9876' });
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(decrypt(stored[0]!)).toBe(second);
    expect(await provider(id)).toMatchObject({ validated_live_at: null, credential_version: 2 });
    expect(await actions()).toContain('ai_credential.rotated');
  });

  it('revokes a key, disables the provider and never reuses a version', async () => {
    const id = await create();
    await put(a.owner, id, 0);
    await admin('UPDATE ai_providers SET enabled = true, validated_live_at = now() WHERE id = $1', [id]);
    expect((await revoke(a.owner, id, 1)).status).toBe(204);
    expect(await rows()).toEqual([]);
    expect(await provider(id)).toMatchObject({ enabled: false, validated_live_at: null, credential_version: 2 });
    expect(await actions()).toEqual(expect.arrayContaining(['ai_credential.revoked', 'ai_provider.disabled']));
    expect((await revoke(a.owner, id, 2)).status).toBe(404);
    expect((await put(a.owner, id, 2)).body.version).toBe(3);
  });

  it.each([[1, null], [4, null], [15, null], [16, 'abcd']] as const)('shows a fragment of a %i character key only when most of it stays hidden', async (length, expected) => {
    const id = await create();
    const apiKey = 'x'.repeat(Math.max(0, length - 4)) + 'abcd'.slice(4 - Math.min(4, length));
    expect(apiKey).toHaveLength(length);
    expect((await put(a.owner, id, 0, apiKey)).body.lastFour).toBe(expected);
    expect((await rows())[0]!.hint).toBe(expected);
  });

  it('keeps the key out of responses, logs, audit entries and every other stored value', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const write = vi.spyOn(process.stdout, 'write');
    const writeError = vi.spyOn(process.stderr, 'write');
    try {
      const id = await create();
      const outputs = [
        await put(a.owner, id, 0),
        await put(a.owner, id, 1, `${KEY} with space`),
        await a.owner.request('PUT', credential(id), { apiKey: KEY, version: 1, extra: KEY }),
        await put(a.owner, id, 0),
        await put(member.client, id, 1),
      ];
      const malformed = await fetch(new URL(credential(id), app.url), {
        method: 'PUT', headers: { origin: APP_URL, cookie: a.owner.cookie, 'content-type': 'application/json' }, body: `{"apiKey": "${KEY}`,
      });
      expect(malformed.status).toBeGreaterThanOrEqual(400);
      const seen = JSON.stringify([outputs.map((o) => o.body), await malformed.text(), ...spies.map((s) => s.mock.calls), write.mock.calls, writeError.mock.calls]);
      expect(seen).not.toContain(KEY.slice(0, 24));
      expect(await everyStoredValue()).not.toContain(KEY.slice(0, 24));
    } finally {
      for (const spy of [...spies, write, writeError]) spy.mockRestore();
    }
  });

  it('stores no key for a provider that signs in on its own host', async () => {
    const id = await create(a.owner, 'ollama');
    const response = await put(a.owner, id, 0);
    expect([response.status, response.body.error.code]).toEqual([409, 'host_authenticated']);
    expect(await rows()).toEqual([]);
    await admin('UPDATE ai_providers SET credential_version = 1 WHERE id = $1', [id]);
    await expect(admin(
      `INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version)
       VALUES (gen_random_uuid(), $1, $2, '\\x01', '\\x02', 'k', 'rsa-oaep-256+aes-256-gcm', 1)`,
      [a.workspaceId, id],
    )).rejects.toMatchObject({ code: '23514', message: 'this provider stores no key' });
  });

  it('rejects input it does not accept', async () => {
    const id = await create();
    for (const body of [{}, { apiKey: KEY }, { apiKey: '', version: 0 }, { apiKey: 'a b', version: 0 }, { apiKey: 'key\n', version: 0 }, { apiKey: 'x'.repeat(4097), version: 0 }, { apiKey: KEY, version: -1 }, { apiKey: KEY, version: '0' }]) {
      expect((await a.owner.request('PUT', credential(id), body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    }
    for (const body of [{ kind: 'codex_cli', displayName: 'x' }, { kind: 'openai', displayName: '' }, { kind: 'openai', displayName: 'x', enabled: true }, { kind: 'openai', displayName: 'x', endpointName: 'local' }]) {
      expect((await post(a.owner, body)).status, JSON.stringify(body)).toBe(422);
    }
    for (const query of ['', '?version=', '?version=x', '?version=0&version=0']) {
      expect((await a.owner.request('DELETE', `${credential(id)}${query}`)).status, query).toBe(422);
    }
    for (const key of ['', 'not-a-uuid']) {
      expect((await post(a.owner, { kind: 'openai', displayName: 'x' }, a.workspaceId, key)).status, key).toBe(422);
    }
    expect((await put(a.owner, id, 0, 'x'.repeat(4096))).status).toBe(200);
  });

  it('answers 503 and stores nothing when no encryption key is configured', async () => {
    const bare = await startApp(false, [], '');
    try {
      const client = new Client(bare.url);
      await client.signIn(a.email);
      const id = await create(client);
      const response = await put(client, id, 0);
      expect([response.status, response.body.error.code]).toEqual([503, 'credentials_unavailable']);
      expect(await rows()).toEqual([]);
    } finally {
      await bare.close();
    }
  });

  it('refuses to start with a private key or a damaged key as the public key', async () => {
    await expect(startApp(false, [], CREDENTIAL_KEYS.privateKey)).rejects.toThrow();
    await expect(startApp(false, [], 'damaged')).rejects.toThrow();
  });
});

describe('replayed and stale requests', () => {
  it('cannot undo a later rotation or revocation', async () => {
    const id = await create();
    expect((await put(manager.client, id, 0)).status).toBe(200);
    const newer = 'sk-synthetic-CCCCCCCCCCCCCCCCCCCC-1111';
    expect((await put(a.owner, id, 1, newer)).status).toBe(200);

    const replay = await put(manager.client, id, 0);
    expect([replay.status, replay.body.error]).toEqual([409, { code: 'stale_version', message: 'The provider is at version 2' }]);
    expect((await revoke(manager.client, id, 1)).status).toBe(409);
    expect(decrypt((await rows())[0]!)).toBe(newer);

    expect((await revoke(a.owner, id, 2)).status).toBe(204);
    expect((await put(manager.client, id, 0)).status).toBe(409);
    expect((await put(manager.client, id, 2, newer)).status).toBe(409);
    expect(await rows()).toEqual([]);
  });

  it('creates one provider for one idempotency key in each workspace', async () => {
    const key = crypto.randomUUID();
    const body = { kind: 'openai', displayName: 'Once' };
    const first = await post(a.owner, body, a.workspaceId, key);
    const again = await post(manager.client, body, a.workspaceId, key.toUpperCase());
    expect([again.status, again.body]).toEqual([201, first.body]);
    const different = await post(a.owner, { ...body, displayName: 'Twice' }, a.workspaceId, key);
    expect([different.status, different.body.error.code]).toEqual([409, 'idempotency_conflict']);
    const elsewhere = await post(b.owner, body, b.workspaceId, key);
    expect(elsewhere.body.id).not.toBe(first.body.id);
    expect(first.body.id).not.toBe(key);
    expect(await actions()).toEqual(['ai_provider.created', 'ai_provider.created']);
  });

  it('creates once when the same key arrives twice at once', async () => {
    const key = crypto.randomUUID();
    const body = { kind: 'openai', displayName: 'Once' };
    const both = await Promise.all([post(a.owner, body, a.workspaceId, key), post(manager.client, body, a.workspaceId, key)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0]!.body).toEqual(both[1]!.body);
    expect(await actions()).toEqual(['ai_provider.created']);
  });

  it('accepts one version range for replacing and revoking', async () => {
    const id = await create();
    await put(a.owner, id, 0);
    await admin('UPDATE ai_providers SET credential_version = 2147483646 WHERE id = $1', [id]);
    expect((await put(a.owner, id, 2147483646)).body.version).toBe(2147483647);
    expect((await put(a.owner, id, 2147483647)).status).toBe(422);
    expect((await revoke(a.owner, id, 2147483647)).status).toBe(422);
  });

  it('keeps nothing when the audit entry cannot be written', async () => {
    const id = await create();
    await put(a.owner, id, 0);
    const before = await rows();
    await admin("CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$");
    await admin('CREATE TRIGGER test_refuse_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await put(a.owner, id, 1, 'sk-synthetic-DDDDDDDDDDDDDDDDDDDD-2222')).status).toBe(500);
      expect((await revoke(a.owner, id, 1)).status).toBe(500);
    } finally {
      error.mockRestore();
      await admin('DROP FUNCTION test_refuse_audit() CASCADE');
    }
    expect(await rows()).toEqual(before);
    expect(await provider(id)).toMatchObject({ credential_version: 1 });
  });

  it('limits how often one client may write', async () => {
    const limited = await startApp(true);
    try {
      const client = new Client(limited.url);
      await client.signIn(a.email);
      const id = await create(client);
      const statuses = [];
      for (let version = 0; version < 21; version++) statuses.push((await put(client, id, version)).status);
      expect(statuses).toEqual([...Array<number>(19).fill(200), 429, 429]);
      expect(await provider(id)).toMatchObject({ credential_version: 19 });
    } finally {
      await limited.close();
    }
  });
});

describe('who may manage provider keys', () => {
  it('allows owners and admins and no one else', async () => {
    const id = await create(manager.client);
    for (const [client, status] of [[new Client(app.url), 401], [member.client, 403], [b.owner, 404]] as const) {
      expect((await post(client, { kind: 'openai', displayName: 'x' })).status).toBe(status);
      expect((await put(client, id, 0)).status).toBe(status);
      expect((await revoke(client, id, 0)).status).toBe(status);
    }
    expect(await rows()).toEqual([]);
    expect((await put(manager.client, id, 0)).status).toBe(200);
    expect((await revoke(manager.client, id, 1)).status).toBe(204);
  });

  it('requires the application origin', async () => {
    const id = await create();
    expect((await a.owner.request('PUT', credential(id), { apiKey: KEY, version: 0 }, { origin: 'http://evil.test' })).status).toBe(403);
    expect(await rows()).toEqual([]);
  });

  it('generates identifiers itself and answers the same for unknown and foreign ones', async () => {
    const foreign = await create(b.owner, 'openai', b.workspaceId);
    await put(b.owner, foreign, 0, KEY, b.workspaceId);
    const before = await rows();
    const chosen = await post(a.owner, { id: foreign, kind: 'openai', displayName: 'x' });
    expect(chosen.status).toBe(422);
    const unknown = await put(a.owner, crypto.randomUUID(), 1);
    const other = await put(a.owner, foreign, 1);
    expect([other.status, other.body]).toEqual([unknown.status, unknown.body]);
    expect(other.status).toBe(404);
    expect((await revoke(a.owner, foreign, 1)).status).toBe(404);
    expect(await rows()).toEqual(before);
  });
});

describe('the database limits on the API role', () => {
  it('stores a key only under its provider\'s current version', async () => {
    const id = await create();
    await expect(admin(
      `INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version)
       VALUES (gen_random_uuid(), $1, $2, '\\x01', '\\x02', 'k', 'rsa-oaep-256+aes-256-gcm', 1)`,
      [a.workspaceId, id],
    )).rejects.toMatchObject({ code: '23514' });
  });

  it.each([
    ['ollama', 1, 'this provider stores no key'],
    ['openai', 2, "a key carries its provider's current version"],
  ])('checks a key written before its %s provider in the same statement', async (kind, providerVersion, message) => {
    await expect(admin(
      `WITH early AS (
         INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version)
         VALUES (gen_random_uuid(), '${a.workspaceId}', '44444444-4444-4444-8444-444444444444', '\\x01', '\\x02', 'k', 'rsa-oaep-256+aes-256-gcm', 1)
         RETURNING provider_id)
       INSERT INTO ai_providers (id, workspace_id, kind, display_name, credential_version)
       SELECT provider_id, '${a.workspaceId}', '${kind}', 'late', ${providerVersion} FROM early`,
    )).rejects.toMatchObject({ code: '23514', message });
    expect(await rows()).toEqual([]);
  });

  it('cannot validate a provider or skip a version', async () => {
    const id = await create();
    const client = new pg.Client({ connectionString: urls.app });
    await client.connect();
    try {
      for (const set of ['validated_live_at = now()', 'credential_version = 5', 'credential_version = -1']) {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [a.workspaceId, a.userId]);
        await expect(client.query(`UPDATE ai_providers SET ${set} WHERE id = '${id}'`), set).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK');
      }
    } finally {
      await client.end();
    }
  });
});

describe('writes and role changes take locks in one order (R-28)', () => {
  const blockedOnWorkspace = async () => {
    for (let i = 0; i < 200; i++) {
      const waiting = await admin("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND usename = 'osp_app' AND query LIKE 'SELECT id FROM workspaces%'");
      if (waiting.length) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the write never waited for the workspace lock');
  };

  it.each(['set', 'replace', 'revoke', 'create'])('%s waits for the workspace before it locks any membership', async (operation) => {
    const id = await create();
    if (operation !== 'set') await put(a.owner, id, 0);
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      const request = operation === 'create'
        ? post(manager.client, { kind: 'openai', displayName: 'x' })
        : operation === 'revoke'
          ? revoke(manager.client, id, 1)
          : put(manager.client, id, operation === 'set' ? 0 : 1);
      await blockedOnWorkspace();
      await holder.query('SELECT 1 FROM memberships WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE NOWAIT', [a.workspaceId, manager.userId]);
      await holder.query('COMMIT');
      expect((await request).status).toBeLessThan(300);
    } finally {
      await holder.end();
    }
  });

  it('refuses a write whose session expired while it waited', async () => {
    const id = await create();
    const holder = new pg.Client({ connectionString: urls.admin });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
      const request = put(manager.client, id, 0);
      await blockedOnWorkspace();
      await admin("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [manager.userId]);
      await holder.query('COMMIT');
      expect((await request).status).toBe(401);
      expect(await rows()).toEqual([]);
    } finally {
      await holder.end();
    }
  });

  it('survives writes racing with demotion without a deadlock', async () => {
    const id = await create();
    const deadlocks = async () => (await admin<{ n: number }>('SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()'))[0]!.n;
    const before = await deadlocks();
    const role = `/api/v1/workspaces/${a.workspaceId}/members/${manager.userId}`;
    for (let round = 0; round < 8; round++) {
      const current = (await provider(id)).credential_version;
      const results = await Promise.all([
        put(manager.client, id, current),
        a.owner.request('PATCH', role, { role: 'member' }),
        put(a.owner, id, current),
      ]);
      expect([200, 403, 409]).toContain(results[0]!.status);
      expect(results[1]!.status).toBe(200);
      expect([200, 409]).toContain(results[2]!.status);
      expect([results[0]!.status, results[2]!.status]).toContain(200);
      expect((await a.owner.request('PATCH', role, { role: 'admin' })).status).toBe(200);
    }
    expect(await deadlocks()).toBe(before);
    expect(await rows()).toHaveLength(1);
  });
});
