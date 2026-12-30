import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { requireEnv } from '@osp/shared';

export interface ProvisionUrls {
  admin: string;
  migrator: string;
  app: string;
  worker: string;
}

const EXPECTED = { migrator: 'osp_migrator', app: 'osp_app', worker: 'osp_worker' } as const;

/** Creates the three least-privilege roles. Needs a PostgreSQL administrator; idempotent. */
export async function provision(urls: ProvisionUrls): Promise<void> {
  const client = new pg.Client({ connectionString: urls.admin });
  await client.connect();
  try {
    for (const key of ['migrator', 'app', 'worker'] as const) {
      const url = new URL(urls[key]);
      const role = EXPECTED[key];
      if (url.username !== role) throw new Error(`The ${key} connection URL must use the role ${role}`);
      const password = decodeURIComponent(url.password);
      if (!password) throw new Error(`The ${key} connection URL has no password`);
      const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!rowCount) await client.query(`CREATE ROLE ${role}`);
      await client.query(
        `ALTER ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${client.escapeLiteral(password)}`,
      );
    }
    const database = client.escapeIdentifier(new URL(urls.migrator).pathname.slice(1));
    await client.query(`ALTER DATABASE ${database} OWNER TO ${EXPECTED.migrator}`);
    await client.query(`ALTER SCHEMA public OWNER TO ${EXPECTED.migrator}`);
  } finally {
    await client.end();
  }
}

/** The administrator password is read from a file where one is named, so it is in no container setting. */
export function adminUrl(env: NodeJS.ProcessEnv): string {
  const url = requireEnv(env, 'ADMIN_DATABASE_URL');
  if (!env.ADMIN_DATABASE_PASSWORD_FILE) return url;
  const withPassword = new URL(url);
  withPassword.password = encodeURIComponent(readFileSync(env.ADMIN_DATABASE_PASSWORD_FILE, 'utf8').trim());
  return withPassword.href;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await provision({
    admin: adminUrl(process.env),
    migrator: requireEnv(process.env, 'MIGRATION_DATABASE_URL'),
    app: requireEnv(process.env, 'DATABASE_URL'),
    worker: requireEnv(process.env, 'WORKER_DATABASE_URL'),
  });
  console.log('Database roles provisioned.');
}
