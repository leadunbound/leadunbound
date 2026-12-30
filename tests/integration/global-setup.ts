import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { provision } from '@osp/database/provision';
import { urls } from './env.js';

/** Recreates the dedicated osp_test database and applies the real migrations. */
export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: urls.adminMaintenance });
  await client.connect();
  await client.query('DROP DATABASE IF EXISTS osp_test WITH (FORCE)');
  await client.query('CREATE DATABASE osp_test');
  await client.end();
  await provision(urls);
  execFileSync('pnpm', ['--filter', '@osp/database', 'db:migrate'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: urls.migrator, CHECKPOINT_DISABLE: '1' },
    stdio: 'pipe',
  });
}
