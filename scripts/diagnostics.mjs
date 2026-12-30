// N28: a report an operator can pass on. Versions, service health, applied migrations, counts of work by state and
// which settings are set. No setting's value, no log line and no record is read, so it holds no secret or personal data.
// Usage, in the installation's folder: node scripts/diagnostics.mjs > diagnostics.json
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { release, arch, platform } from 'node:os';

const run = (args) => {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const query = (sql) => run(['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'osp', '-tA', '-F', '|', '-c', sql])?.split('\n').filter(Boolean) ?? null;
const counts = (table, column) => query(`SELECT ${column}::text, count(*) FROM ${table} GROUP BY 1 ORDER BY 1`)?.map((line) => line.split('|')).map(([state, n]) => ({ state, count: Number(n) })) ?? null;

const settings = {};
for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const found = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
  if (!found) continue;
  const [, name, value] = found;
  // Switches are shown as on or off; everything else only as set or not.
  settings[name] = name.endsWith('_ENABLED') ? (value === 'true' ? 'on' : 'off') : value ? 'set' : 'empty';
}

console.log(JSON.stringify({
  takenAt: new Date().toISOString(),
  version: JSON.parse(readFileSync('package.json', 'utf8')).version,
  host: { platform: platform(), release: release(), arch: arch() },
  docker: run(['version', '--format', '{{.Server.Version}}']),
  compose: run(['compose', 'version', '--short']),
  services: run(['compose', 'ps', '--all', '--format', '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}'])?.split('\n').filter(Boolean).map((line) => {
    const [service, state, health, exit] = line.split('|');
    return { service, state, health: health || null, exit: Number(exit) };
  }) ?? null,
  migrations: query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY 1'),
  failedMigrations: query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY 1'),
  jobs: counts('jobs', 'status'),
  agentRuns: counts('agent_runs', 'status'),
  aiTasks: counts('ai_tasks', 'state'),
  outreach: counts('enrollments', 'state'),
  settings,
}, null, 2));
