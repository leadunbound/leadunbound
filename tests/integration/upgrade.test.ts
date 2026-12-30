import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { provision } from '@osp/database/provision';
import { urls } from './env.js';

const database = `osp_upgrade_${crypto.randomUUID().replaceAll('-', '')}`;
const inDatabase = (url: string) => url.replace(/\/[^/]+$/, `/${database}`);
const migration = (name: string) =>
  readFile(new URL(`../../packages/database/prisma/migrations/${name}/migration.sql`, import.meta.url), 'utf8');

async function query(url: string, sql: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

describe('upgrading an installation that has pending invitations', () => {
  it('revokes Owner invitations and those the sender could not send now', async () => {
    await query(urls.adminMaintenance, `CREATE DATABASE ${database}`);
    try {
      await provision({
        admin: inDatabase(urls.admin),
        migrator: inDatabase(urls.migrator),
        app: inDatabase(urls.app),
        worker: inDatabase(urls.worker),
      });
      const migrator = inDatabase(urls.migrator);
      await query(migrator, await migration('20261223000000_init'));
      const workspace = '11111111-1111-4111-8111-111111111111';
      await query(migrator, `
        INSERT INTO users (id, name, email, updated_at)
        SELECT id, id, id || '@example.test', now() FROM unnest(ARRAY['owner','admin','member']) AS id;
        INSERT INTO sessions (id, token, user_id, expires_at, updated_at)
        VALUES ('s1', 't1', 'owner', now() + interval '1 day', now());
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO memberships (workspace_id, user_id, role)
        SELECT '${workspace}', id, id::"Role" FROM users;
        INSERT INTO invitations (id, workspace_id, email, role, token_hash, expires_at, created_by_id)
        SELECT gen_random_uuid(), '${workspace}', sender || '-' || role, role::"Role", sender || '-' || role, now() + interval '1 day', sender
        FROM unnest(ARRAY['owner','admin','member','gone']) AS sender, unnest(ARRAY['owner','admin','member']) AS role;`);
      await query(migrator, await migration('20261224000000_ownership'));
      await query(migrator, await migration('20261224010000_session_revocation'));
      expect(await query(migrator, 'SELECT id, auth_epoch FROM sessions')).toEqual([{ id: 's1', auth_epoch: 0 }]);
      const kept = await query(migrator, 'SELECT email FROM invitations WHERE revoked_at IS NULL ORDER BY email');
      expect(kept.map((row) => row.email)).toEqual(['admin-member', 'owner-admin', 'owner-member']);
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${database} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back AI persistence', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261224020000_ai_persistence.sql', import.meta.url), 'utf8');

  it('keeps existing data, removes only its own objects and can be applied again', async () => {
    const name = `osp_rollback_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      for (const step of ['20261223000000_init', '20261224000000_ownership', '20261224010000_session_revocation']) {
        await query(migrator, await migration(step));
      }
      const workspace = '22222222-2222-4222-8222-222222222222';
      await query(migrator, `
        INSERT INTO users (id, name, email, updated_at) VALUES ('owner', 'Owner', 'owner@example.test', now());
        INSERT INTO sessions (id, token, user_id, expires_at, updated_at) VALUES ('s1', 't1', 'owner', now() + interval '1 day', now());
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO memberships (workspace_id, user_id, role) VALUES ('${workspace}', 'owner', 'owner');`);
      const schema = () => query(migrator, `
        SELECT 'table' AS kind, tablename AS name FROM pg_tables WHERE schemaname = 'public'
        UNION ALL SELECT 'function', p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        UNION ALL SELECT 'trigger', tgname FROM pg_trigger WHERE NOT tgisinternal
        UNION ALL SELECT 'policy', tablename || '.' || policyname FROM pg_policies
        ORDER BY 1, 2`);
      const data = () => query(migrator, `
        SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM sessions) AS sessions,
          (SELECT count(*)::int FROM memberships) AS memberships, (SELECT name FROM workspaces) AS workspace`);
      const before = { schema: await schema(), data: await data() };

      await query(migrator, await migration('20261224020000_ai_persistence'));
      expect(await data()).toEqual(before.data);
      await query(migrator, `
        INSERT INTO ai_providers (id, workspace_id, kind, display_name) VALUES (gen_random_uuid(), '${workspace}', 'openai', 'Synthetic');
        INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm)
          SELECT gen_random_uuid(), workspace_id, id, '\\x01', '\\x02', 'k', 'synthetic' FROM ai_providers;
        INSERT INTO ai_settings (workspace_id) VALUES ('${workspace}');`);

      await query(migrator, await rollback());
      expect(await schema()).toEqual(before.schema);
      expect(await data()).toEqual(before.data);

      await query(migrator, await migration('20261224020000_ai_persistence'));
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_providers')).toEqual([{ n: 0 }]);
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back encrypted credential storage', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261225000000_ai_credential_storage.sql', import.meta.url), 'utf8');

  it('drops the synthetic fixtures and all keys, keeps providers and their replay counter, and applies again', async () => {
    const name = `osp_credentials_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      for (const step of ['20261223000000_init', '20261224000000_ownership', '20261224010000_session_revocation', '20261224020000_ai_persistence']) {
        await query(migrator, await migration(step));
      }
      const workspace = '33333333-3333-4333-8333-333333333333';
      await query(migrator, `
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO ai_providers (id, workspace_id, kind, display_name) VALUES (gen_random_uuid(), '${workspace}', 'openai', 'Synthetic');
        INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm)
          SELECT gen_random_uuid(), workspace_id, id, '\\x01', '\\x02', 'k', 'synthetic' FROM ai_providers;`);
      const schema = () => query(migrator, `
        SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS detail
          FROM information_schema.columns WHERE table_schema = 'public'
        UNION ALL SELECT 'constraint', conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
        UNION ALL SELECT 'function', p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        UNION ALL SELECT 'trigger', pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
        UNION ALL SELECT 'table grant', table_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public'
        UNION ALL SELECT 'column grant', table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.column_privileges WHERE table_schema = 'public'
        UNION ALL SELECT 'index', indexdef FROM pg_indexes WHERE schemaname = 'public'
        UNION ALL SELECT 'policy', tablename || ' ' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies
        ORDER BY 1, 2`);
      const before = await schema();

      await query(migrator, await migration('20261225000000_ai_credential_storage'));
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_credentials')).toEqual([{ n: 0 }]);
      expect(await query(migrator, 'SELECT display_name, credential_version FROM ai_providers')).toEqual([{ display_name: 'Synthetic', credential_version: 0 }]);
      await query(migrator, 'UPDATE ai_providers SET credential_version = 1');
      await query(migrator, `
        INSERT INTO ai_credentials (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm, version, hint)
          SELECT gen_random_uuid(), workspace_id, id, '\\x01', '\\x02', 'k', 'rsa-oaep-256+aes-256-gcm', 1, 'abcd' FROM ai_providers;`);

      await query(migrator, 'UPDATE ai_providers SET credential_version = 7');
      await query(migrator, await rollback());
      const kept = (row: { detail: string }) => !/^ai_providers(\.credential_version | ai_providers_credential_version_not_null )/.test(row.detail);
      expect((await schema()).filter(kept)).toEqual(before);
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_providers')).toEqual([{ n: 1 }]);

      await query(migrator, await migration('20261225000000_ai_credential_storage'));
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_credentials')).toEqual([{ n: 0 }]);
      expect(await query(migrator, 'SELECT credential_version FROM ai_providers')).toEqual([{ credential_version: 7 }]);
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back AI execution', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261226000000_ai_execution.sql', import.meta.url), 'utf8');

  it('keeps existing data, removes only its own objects and can be applied again', async () => {
    const name = `osp_execution_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      for (const step of ['20261223000000_init', '20261224000000_ownership', '20261224010000_session_revocation', '20261224020000_ai_persistence', '20261225000000_ai_credential_storage']) {
        await query(migrator, await migration(step));
      }
      const workspace = '44444444-4444-4444-8444-444444444444';
      await query(migrator, `
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO ai_settings (workspace_id) VALUES ('${workspace}');`);
      const schema = () => query(migrator, `
        SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS detail
          FROM information_schema.columns WHERE table_schema = 'public'
        UNION ALL SELECT 'function', p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        UNION ALL SELECT 'trigger', pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
        UNION ALL SELECT 'table grant', table_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public'
        UNION ALL SELECT 'column grant', table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.column_privileges WHERE table_schema = 'public'
        UNION ALL SELECT 'policy', tablename || ' ' || policyname FROM pg_policies
        ORDER BY 1, 2`);
      const before = await schema();

      await query(migrator, await migration('20261226000000_ai_execution'));
      expect(await query(migrator, 'SELECT no_history FROM ai_settings')).toEqual([{ no_history: false }]);
      await query(migrator, await rollback());
      expect(await schema()).toEqual(before);
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_settings')).toEqual([{ n: 1 }]);
      await query(migrator, await migration('20261226000000_ai_execution'));
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back provider settings', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261227000000_ai_provider_settings.sql', import.meta.url), 'utf8');

  it('keeps existing data, removes only its own objects and can be applied again', async () => {
    const name = `osp_provider_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      for (const step of ['20261223000000_init', '20261224000000_ownership', '20261224010000_session_revocation', '20261224020000_ai_persistence', '20261225000000_ai_credential_storage', '20261226000000_ai_execution']) {
        await query(migrator, await migration(step));
      }
      const workspace = '55555555-5555-4555-8555-555555555555';
      await query(migrator, `
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO ai_settings (workspace_id) VALUES ('${workspace}');`);
      const schema = () => query(migrator, `
        SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS detail
          FROM information_schema.columns WHERE table_schema = 'public'
        UNION ALL SELECT 'function', p.oid::regprocedure::text || ' ' || md5(p.prosrc) || ' ' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        UNION ALL SELECT 'trigger', pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
        UNION ALL SELECT 'table grant', table_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public'
        UNION ALL SELECT 'column grant', table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.column_privileges WHERE table_schema = 'public'
        UNION ALL SELECT 'policy', tablename || ' ' || policyname FROM pg_policies
        ORDER BY 1, 2`);
      const before = await schema();

      await query(migrator, await migration('20261227000000_ai_provider_settings'));
      await query(migrator, await rollback());
      expect(await schema()).toEqual(before);
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM ai_settings')).toEqual([{ n: 1 }]);
      await query(migrator, await migration('20261227000000_ai_provider_settings'));
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back the workspace default route', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261228000000_ai_default_route.sql', import.meta.url), 'utf8');

  it('keeps the per-task routes, drops only the default and can be applied again', async () => {
    const name = `osp_default_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      for (const step of ['20261223000000_init', '20261224000000_ownership', '20261224010000_session_revocation', '20261224020000_ai_persistence', '20261225000000_ai_credential_storage', '20261226000000_ai_execution', '20261227000000_ai_provider_settings']) {
        await query(migrator, await migration(step));
      }
      const workspace = '66666666-6666-4666-8666-666666666666';
      const provider = '77777777-7777-4777-8777-777777777777';
      await query(migrator, `
        INSERT INTO workspaces (id, name, updated_at) VALUES ('${workspace}', 'Old', now());
        INSERT INTO ai_providers (id, workspace_id, kind, display_name) VALUES ('${provider}', '${workspace}', 'ollama', 'Old');
        INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ('${workspace}', 'qualifyLead', '${provider}', 'kept');`);
      const routes = () => query(migrator, 'SELECT task, model FROM ai_task_routes ORDER BY task');

      await query(migrator, await migration('20261228000000_ai_default_route'));
      expect(await routes()).toEqual([{ task: 'qualifyLead', model: 'kept' }]);
      await query(migrator, `INSERT INTO ai_task_routes (workspace_id, task, provider_id, model) VALUES ('${workspace}', 'default', '${provider}', 'shared')`);
      await query(migrator, await rollback());
      expect(await routes()).toEqual([{ task: 'qualifyLead', model: 'kept' }]);
      await expect(query(migrator, `UPDATE ai_task_routes SET task = 'default'`)).rejects.toMatchObject({ code: '23514' });
      await query(migrator, await migration('20261228000000_ai_default_route'));
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});

describe('adding and rolling back signals and companies', () => {
  const rollback = () => readFile(new URL('../../packages/database/prisma/rollback/20261229000000_signals.sql', import.meta.url), 'utf8');

  it('keeps existing data, removes only its own objects and can be applied again', async () => {
    await query(urls.adminMaintenance, `CREATE DATABASE ${database}`);
    try {
      await provision({ admin: inDatabase(urls.admin), migrator: inDatabase(urls.migrator), app: inDatabase(urls.app), worker: inDatabase(urls.worker) });
      const migrator = inDatabase(urls.migrator);
      const earlier = (await readdir(new URL('../../packages/database/prisma/migrations/', import.meta.url))).filter((name) => /^\d/.test(name) && name < '20261229000000_signals').sort();
      for (const name of earlier) await query(migrator, await migration(name));
      await query(migrator, "INSERT INTO workspaces (id, name, updated_at) VALUES ('11111111-1111-4111-8111-111111111111', 'Old', now())");
      const objects = () => query(migrator, `
        SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
        UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`);
      const before = await objects();
      await query(migrator, await migration('20261229000000_signals'));
      await query(migrator, await rollback());
      expect(await objects()).toEqual(before);
      expect(await query(migrator, 'SELECT name FROM workspaces')).toEqual([{ name: 'Old' }]);
      await query(migrator, await migration('20261229000000_signals'));
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${database} WITH (FORCE)`);
    }
  });
});

describe('rolling back and restoring the session protection (G14, ADR-033)', () => {
  const script = (suffix: string) => readFile(new URL(`../../packages/database/prisma/rollback/20261224010000_session_revocation${suffix}.sql`, import.meta.url), 'utf8');

  it('removes both triggers, then ends every session and restores the protection, on the current schema', async () => {
    const name = `osp_sessions_${crypto.randomUUID().replaceAll('-', '')}`;
    const inside = (url: string) => url.replace(/\/[^/]+$/, `/${name}`);
    await query(urls.adminMaintenance, `CREATE DATABASE ${name}`);
    try {
      await provision({ admin: inside(urls.admin), migrator: inside(urls.migrator), app: inside(urls.app), worker: inside(urls.worker) });
      const migrator = inside(urls.migrator);
      const all = (await readdir(new URL('../../packages/database/prisma/migrations/', import.meta.url))).filter((entry) => /^\d/.test(entry)).sort();
      for (const step of all) await query(migrator, await migration(step));
      // A recovered account: its epoch has risen, so an attempt that read the old one must not get a session.
      await query(migrator, `INSERT INTO users (id, name, email, updated_at, sessions_epoch) VALUES ('owner', 'Owner', 'owner@example.test', now(), 1)`);
      let token = 0;
      const signIn = (epoch: number) =>
        query(migrator, `INSERT INTO sessions (id, token, user_id, expires_at, updated_at, auth_epoch)
          VALUES ('s${++token}', 't${token}', 'owner', now() + interval '1 day', now(), ${epoch})`);
      const triggers = () => query(migrator, `SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = 'sessions'::regclass AND NOT tgisinternal ORDER BY 1`);
      const before = await triggers();
      await signIn(1);
      await expect(signIn(0)).rejects.toThrow(/recovered/);

      await query(migrator, await script(''));
      expect(await triggers()).toEqual([]);
      // What the earlier version has: no protection. The restore must therefore trust no session made meanwhile.
      await signIn(0);

      await query(migrator, await script('.restore'));
      expect(await query(migrator, 'SELECT count(*)::int AS n FROM sessions')).toEqual([{ n: 0 }]);
      expect(await triggers()).toEqual(before);
      await expect(signIn(0)).rejects.toThrow(/recovered/);
      await signIn(1);
    } finally {
      await query(urls.adminMaintenance, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});
