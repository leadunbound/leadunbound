import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { requireEnv } from '@osp/shared';

export const RECOVERY_ACTIONS = ['grant', 'revoke', 'remove'] as const;
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];

export interface RecoveryRequest {
  action: RecoveryAction;
  workspaceId: string;
  email: string;
  operator: string;
  reason: string;
  confirm?: string;
}

export interface RecoveryResult {
  applied: boolean;
  workspaceName: string;
  userId: string;
  accountCreatedAt: Date;
  before: string | null;
  after: string | null;
  ownersAfter: number;
}

export class RecoveryError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUDIT = { grant: 'operator.owner.granted', revoke: 'operator.owner.revoked', remove: 'operator.owner.removed' } as const;

export function printable(value: string): string {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

function validate(request: RecoveryRequest): void {
  if (!RECOVERY_ACTIONS.includes(request.action)) throw new RecoveryError('The action must be grant, revoke or remove');
  if (!UUID.test(request.workspaceId)) throw new RecoveryError('The workspace identifier is not a UUID');
  if (!request.email.trim()) throw new RecoveryError('An email address is required');
  if (!request.operator.trim() || request.operator.length > 100) throw new RecoveryError('Name the operator (at most 100 characters)');
  if (!request.reason.trim() || request.reason.length > 500) throw new RecoveryError('Give a reason (at most 500 characters)');
}

const BLOCKED = new Set(['55P03', '40P01']);

export async function recoverOwner(databaseUrl: string, request: RecoveryRequest, lockTimeoutMs = 30_000): Promise<RecoveryResult> {
  validate(request);
  const { action, workspaceId } = request;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await client.query("SELECT set_config('lock_timeout', $1, true)", [String(lockTimeoutMs)]);
    const { rows: [role] } = await client.query<{ owns: boolean }>(
      "SELECT pg_has_role(current_user, tableowner, 'MEMBER') AS owns FROM pg_tables WHERE schemaname = 'public' AND tablename = 'memberships'",
    );
    if (!role?.owns) throw new RecoveryError('Use the migration connection; runtime roles cannot recover ownership');
    const address = request.email.trim().toLowerCase();
    const { rows: [user] } = await client.query<{ id: string; created_at: Date }>('SELECT id, created_at FROM users WHERE email = $1', [address]);
    if (user && request.confirm !== undefined) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('recover-owner', 2))");
      await client.query('SELECT 1 FROM sessions WHERE user_id = $1 ORDER BY id FOR UPDATE', [user.id]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [user.id]);
    }
    const lock = request.confirm === undefined ? '' : ' FOR UPDATE';
    const { rows: [workspace] } = await client.query<{ name: string }>(`SELECT name FROM workspaces WHERE id = $1${lock}`, [workspaceId]);
    if (!workspace) throw new RecoveryError('Workspace not found');
    if (!user) throw new RecoveryError('No account has that email address');
    const { rows: [membership] } = await client.query<{ role: string }>(
      'SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, user.id],
    );
    const before = membership?.role ?? null;
    if (action === 'grant' && before === 'owner') throw new RecoveryError('That account is already an owner');
    if (action !== 'grant' && before !== 'owner') throw new RecoveryError('That account is not an owner of this workspace');
    const { rows: [count] } = await client.query<{ owners: number }>(
      "SELECT count(*)::int AS owners FROM memberships WHERE workspace_id = $1 AND role = 'owner'",
      [workspaceId],
    );
    const ownersAfter = (count?.owners ?? 0) + (action === 'grant' ? 1 : -1);
    if (ownersAfter < 1) throw new RecoveryError('Refused: this would leave the workspace without an owner. Grant ownership first.');
    const after = action === 'grant' ? 'owner' : action === 'revoke' ? 'member' : null;
    const result = { workspaceName: workspace.name, userId: user.id, accountCreatedAt: user.created_at, before, after, ownersAfter };
    if (request.confirm === undefined) {
      await client.query('ROLLBACK');
      return { applied: false, ...result };
    }
    if (request.confirm !== user.id) throw new RecoveryError('The confirmation does not match the account identifier');

    if (action === 'remove') {
      await client.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [workspaceId, user.id]);
    } else {
      await client.query(
        `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [workspaceId, user.id, after],
      );
    }
    await client.query(
      `UPDATE ownership_offers SET revoked_at = now()
       WHERE workspace_id = $1 AND (user_id = $2 OR created_by_id = $2) AND accepted_at IS NULL AND revoked_at IS NULL`,
      [workspaceId, user.id],
    );
    await client.query(
      `UPDATE invitations SET revoked_at = now()
       WHERE workspace_id = $1 AND (created_by_id = $2 OR email = $3) AND accepted_at IS NULL AND revoked_at IS NULL`,
      [workspaceId, user.id, address],
    );
    const { rows: [state] } = await client.query<{ epoch: number }>(
      `INSERT INTO security_state (id, epoch) VALUES (1, 1)
       ON CONFLICT (id) DO UPDATE SET epoch = security_state.epoch + 1 RETURNING epoch`,
    );
    await client.query('UPDATE users SET sessions_epoch = $2 WHERE id = $1', [user.id, state?.epoch]);
    await client.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await client.query(
      `INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id) VALUES ($1, $2, NULL, $3, 'user', $4)`,
      [randomUUID(), workspaceId, AUDIT[action], user.id],
    );
    await client.query(
      'INSERT INTO operator_audit (id, operator, action, workspace_id, user_id, reason) VALUES ($1, $2, $3, $4, $5, $6)',
      [randomUUID(), request.operator.trim(), AUDIT[action], workspaceId, user.id, request.reason.trim()],
    );
    await client.query('COMMIT');
    return { applied: true, ...result };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (BLOCKED.has((error as { code?: string }).code ?? '')) {
      throw new RecoveryError('Other work held a lock this command needs. Nothing changed; run it again.');
    }
    throw error;
  } finally {
    await client.end();
  }
}

const USAGE = 'usage: recover-owner <grant|revoke|remove> --workspace <uuid> --email <address> --operator <name> --reason <text> [--confirm <account id>]';

export function parseRecoveryArgs(argv: string[]): RecoveryRequest {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: 'string' },
      email: { type: 'string' },
      operator: { type: 'string' },
      reason: { type: 'string' },
      confirm: { type: 'string' },
    },
  });
  const [action, ...extra] = positionals;
  if (extra.length || !action || !values.workspace || !values.email || !values.operator || !values.reason) {
    throw new RecoveryError(USAGE);
  }
  return {
    action: action as RecoveryAction,
    workspaceId: values.workspace,
    email: values.email,
    operator: values.operator,
    reason: values.reason,
    confirm: values.confirm,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const result = await recoverOwner(requireEnv(process.env, 'MIGRATION_DATABASE_URL'), parseRecoveryArgs(process.argv.slice(2)));
    console.log(
      `${result.applied ? 'Applied' : 'Dry run, nothing changed'}: workspace ${printable(result.workspaceName)}, ` +
        `account ${result.userId} created ${result.accountCreatedAt.toISOString()}, role ${result.before ?? 'none'} -> ${result.after ?? 'none'}, owners afterwards: ${result.ownersAfter}.`,
    );
    if (!result.applied) console.log('Verify that the intended person controls this account, then repeat with --confirm <account id>.');
  } catch (error) {
    console.error(error instanceof RecoveryError ? error.message : 'Recovery failed; check operator_audit to see whether it was applied before retrying');
    process.exitCode = 1;
  }
}
