/**
 * SF-02C: an operator purges a workspace at once, for an erasure request. Run with the migration connection. Without
 * --confirm <workspace name> it only shows what would go.
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { requireEnv } from '@osp/shared';
import { printable } from './recover-owner.js';

export interface PurgeRequest {
  workspaceId: string;
  operator: string;
  reason: string;
  confirm?: string;
}

export interface PurgeResult {
  applied: boolean;
  workspaceName: string;
  members: number;
  contacts: number;
}

export class PurgeError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function purgeWorkspace(databaseUrl: string, request: PurgeRequest): Promise<PurgeResult> {
  const { workspaceId, confirm } = request;
  const operator = request.operator.trim();
  const reason = request.reason.trim();
  if (!UUID.test(workspaceId)) throw new PurgeError('The workspace identifier is not a UUID');
  if (!operator || operator.length > 100) throw new PurgeError('Name the operator (at most 100 characters)');
  if (!reason || reason.length > 500) throw new PurgeError('Give a reason (at most 500 characters)');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await client.query("SELECT set_config('lock_timeout', '30s', true)");
    const { rows: [role] } = await client.query<{ owns: boolean }>(
      "SELECT pg_has_role(current_user, tableowner, 'MEMBER') AS owns FROM pg_tables WHERE schemaname = 'public' AND tablename = 'workspaces'",
    );
    if (!role?.owns) throw new PurgeError('Use the migration connection; runtime roles cannot purge a workspace');
    const { rows: [workspace] } = await client.query<{ name: string }>('SELECT name FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId]);
    if (!workspace) throw new PurgeError('Workspace not found');
    const { rows: [counts] } = await client.query<{ members: number; contacts: number }>(
      `SELECT (SELECT count(*) FROM memberships WHERE workspace_id = $1)::int AS members,
              (SELECT count(*) FROM contacts WHERE workspace_id = $1)::int AS contacts`,
      [workspaceId],
    );
    const result = { workspaceName: workspace.name, members: counts!.members, contacts: counts!.contacts };
    if (confirm === undefined) {
      await client.query('ROLLBACK');
      return { applied: false, ...result };
    }
    if (confirm !== workspace.name) throw new PurgeError('The confirmation does not match the workspace name');
    await client.query("INSERT INTO deletion_audit (workspace_id, action, operator, reason) VALUES ($1, 'operator_purged', $2, $3)", [workspaceId, operator, reason]);
    await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    await client.query('COMMIT');
    return { applied: true, ...result };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

const USAGE = 'usage: purge-workspace --workspace <uuid> --operator <name> --reason <text> [--confirm <workspace name>]';

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { workspace: { type: 'string' }, operator: { type: 'string' }, reason: { type: 'string' }, confirm: { type: 'string' } },
  });
  if (!values.workspace || !values.operator || !values.reason) throw new PurgeError(USAGE);
  const result = await purgeWorkspace(requireEnv(process.env, 'MIGRATION_DATABASE_URL'), {
    workspaceId: values.workspace, operator: values.operator, reason: values.reason, confirm: values.confirm,
  });
  console.log(`Workspace ${printable(result.workspaceName)}: ${result.members} members, ${result.contacts} contacts.`);
  console.log(result.applied ? 'Purged.' : 'Nothing changed. To purge, add --confirm with the workspace name.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof PurgeError ? error.message : 'Purge failed; nothing changed');
    process.exitCode = 1;
  });
}
