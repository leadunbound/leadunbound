/**
 * G8: what a restored backup must not bring back. `ledger` is taken from the running database, often enough and before
 * a restore. It holds no address, but it does hold keyed hashes and the password hashes of accounts that changed
 * theirs, so it is protected like a backup. `reconcile` runs on the restored database, with the application stopped:
 * it applies the ledger and ends everything that may have been withdrawn since the backup. It only ever takes away.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { requireEnv } from '@osp/shared';

type Row<K extends string> = Record<K, string | null>;
export interface Ledger {
  takenAt: string;
  workspaces: string[];
  suppressions: Row<'id' | 'workspace_id' | 'kind' | 'value' | 'hash' | 'key_id' | 'created_by_id' | 'created_at'>[];
  removals: Row<'id' | 'workspace_id' | 'actor_user_id' | 'action' | 'target_type' | 'target_id' | 'created_at'>[];
  memberships: Array<{ workspace_id: string; user_id: string; role: string }>;
  passwords: Array<{ user_id: string; hash: string; changed_at: string }>;
  retention: Array<{ workspace_id: string } & Record<(typeof PERIODS)[number], number>>;
  localOnly: string[];
}

const PERIODS = ['excerpt_days', 'signal_days', 'kept_signal_months', 'company_months', 'contact_months', 'processing_record_months'] as const;
const LISTS = ['workspaces', 'suppressions', 'removals', 'memberships', 'passwords', 'retention', 'localOnly'] as const;
const RANK: Record<string, number> = { member: 0, admin: 1, owner: 2 };

export class RestoreError extends Error {}

async function transaction<T>(databaseUrl: string, commit: boolean, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const { rows: [role] } = await client.query<{ owns: boolean }>(
      "SELECT pg_has_role(current_user, tableowner, 'MEMBER') AS owns FROM pg_tables WHERE schemaname = 'public' AND tablename = 'contacts'",
    );
    if (!role?.owns) throw new RestoreError('Use the migration connection; runtime roles cannot reconcile a restore');
    const result = await work(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

export const ledger = (databaseUrl: string): Promise<Ledger> =>
  transaction(databaseUrl, false, async (client) => {
    const rows = async <T extends pg.QueryResultRow>(sql: string) => (await client.query<T>(sql)).rows;
    const ids = async (sql: string) => (await rows<{ id: string }>(sql)).map((row) => row.id);
    return {
      // The database's clock, which its records are stamped with.
      takenAt: (await rows<{ now: Date }>('SELECT clock_timestamp() AS now'))[0]!.now.toISOString(),
      workspaces: await ids('SELECT id FROM workspaces'),
      suppressions: await rows('SELECT id, workspace_id, kind, value, hash, key_id, created_by_id, created_at::text FROM suppression_entries'),
      removals: await rows("SELECT id, workspace_id, actor_user_id, action, target_type, target_id, created_at::text FROM audit_logs WHERE action IN ('contact.erased', 'contact.deleted', 'signal.deleted', 'company.deleted', 'source.deleted') ORDER BY created_at"),
      memberships: await rows('SELECT workspace_id, user_id, role::text AS role FROM memberships'),
      passwords: await rows(`SELECT user_id, password AS hash, updated_at::text AS changed_at FROM accounts a
        WHERE provider_id = 'credential' AND password IS NOT NULL
        AND EXISTS (SELECT 1 FROM audit_logs l WHERE l.action IN ('account.password_changed', 'account.password_reset') AND l.target_id = a.user_id)`),
      retention: await rows(`SELECT workspace_id, ${PERIODS.join(', ')} FROM retention_settings`),
      localOnly: await ids('SELECT workspace_id AS id FROM ai_settings WHERE local_only'),
    };
  });

/** A workspace in the backup that the ledger does not know, although it existed when the ledger was taken. */
async function deleteWorkspaces(client: pg.Client, taken: Ledger) {
  const { rows } = await client.query<{ id: string; name: string }>(
    'DELETE FROM workspaces WHERE NOT (id = ANY($1::uuid[])) AND created_at < $2::timestamptz RETURNING id, name',
    [taken.workspaces, taken.takenAt],
  );
  return rows;
}

/** Removed or demoted since the backup. Nobody is added or raised, and no workspace is left without an owner. */
async function reduceMemberships(client: pg.Client, taken: Ledger) {
  const known = new Map(taken.memberships.map((row) => [`${row.workspace_id} ${row.user_id}`, row.role]));
  const { rows } = await client.query<{ workspaceId: string; userId: string; role: string; email: string }>(
    `SELECT m.workspace_id AS "workspaceId", m.user_id AS "userId", m.role::text AS role, u.email
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ANY($1::uuid[]) AND m.created_at < $2::timestamptz`,
    [taken.workspaces, taken.takenAt],
  );
  const changes = rows.flatMap((member) => {
    const now = known.get(`${member.workspaceId} ${member.userId}`);
    return now === undefined || RANK[now]! < RANK[member.role]! ? [{ ...member, now }] : [];
  });
  const keptOwners: Array<{ workspaceId: string; email: string }> = [];
  let removed = 0;
  let demoted = 0;
  // Those who are not owners first, so that the count of owners is the one that will remain.
  for (const change of [...changes].sort((x, y) => RANK[x.role]! - RANK[y.role]!)) {
    const key = [change.workspaceId, change.userId];
    if (change.role === 'owner') {
      const others = await client.query("SELECT 1 FROM memberships WHERE workspace_id = $1 AND role = 'owner' AND user_id <> $2", key);
      if (!others.rowCount) {
        keptOwners.push({ workspaceId: change.workspaceId, email: change.email });
        continue;
      }
    }
    if (change.now === undefined) {
      await client.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', key);
      removed++;
    } else {
      await client.query('UPDATE memberships SET role = $3::"Role" WHERE workspace_id = $1 AND user_id = $2', [...key, change.now]);
      demoted++;
    }
  }
  return { removed, demoted, keptOwners };
}

/** A password set after the backup replaces the one it replaced, so the old one does not work again. */
async function keepPasswords(client: pg.Client, taken: Ledger) {
  let kept = 0;
  for (const { user_id: user, hash, changed_at: at } of taken.passwords) {
    const updated = await client.query(
      "UPDATE accounts SET password = $2, updated_at = $3::timestamptz WHERE user_id = $1 AND provider_id = 'credential' AND updated_at < $3::timestamptz",
      [user, hash, at],
    );
    kept += updated.rowCount ?? 0;
  }
  return kept;
}

/** Shorter periods and “local only” set since the backup hold again. */
async function tighten(client: pg.Client, taken: Ledger) {
  for (const row of taken.retention) {
    const values = PERIODS.map((column) => row[column]);
    const list = PERIODS.map((column) => `${column} = LEAST(retention_settings.${column}, EXCLUDED.${column})`).join(', ');
    await client.query(
      `INSERT INTO retention_settings (workspace_id, ${PERIODS.join(', ')})
       SELECT $1::uuid, ${PERIODS.map((_, i) => `$${i + 2}::int`).join(', ')} WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = $1::uuid)
       ON CONFLICT (workspace_id) DO UPDATE SET ${list}`,
      [row.workspace_id, ...values],
    );
  }
  await client.query('UPDATE ai_settings SET local_only = true WHERE workspace_id = ANY($1::uuid[])', [taken.localOnly]);
}

/** Deleted or erased since the backup: the same records are removed again. */
async function removeAgain(client: pg.Client, taken: Ledger) {
  let erased = 0;
  for (const removal of taken.removals) {
    const record = [removal.workspace_id, removal.target_id];
    if (removal.action === 'contact.erased') {
      for (const table of ['processing_records', 'contact_permissions', 'consent_evidence']) {
        await client.query(`DELETE FROM ${table} WHERE workspace_id = $1 AND contact_id = $2::uuid`, record);
      }
    }
    if (removal.action === 'contact.erased' || removal.action === 'contact.deleted') {
      // What AI tasks were given about the person, before the links to it go with the contact (R-49).
      await client.query(
        `DELETE FROM ai_task_payloads WHERE workspace_id = $1 AND task_id IN (
          SELECT task_id FROM outreach_proposals WHERE contact_id = $2::uuid
          UNION SELECT p.task_id FROM inbox_proposals p JOIN conversations c ON c.id = p.conversation_id WHERE c.contact_id = $2::uuid)`,
        record,
      );
      erased += (await client.query('DELETE FROM contacts WHERE workspace_id = $1 AND id = $2::uuid', record)).rowCount ?? 0;
    } else if (removal.action === 'signal.deleted') {
      await client.query('DELETE FROM signals WHERE workspace_id = $1 AND id = $2::uuid', record);
    } else if (removal.action === 'company.deleted') {
      await client.query('DELETE FROM companies WHERE workspace_id = $1 AND id = $2::uuid', record);
    } else if (removal.action === 'source.deleted') {
      // What only this source reported goes with it; of a shared record, what may have come from it (CR-004).
      await client.query(
        `DELETE FROM signals s WHERE s.workspace_id = $1
         AND EXISTS (SELECT 1 FROM signal_sightings g WHERE g.signal_id = s.id AND g.source_id = $2::uuid)
         AND NOT EXISTS (SELECT 1 FROM signal_sightings g WHERE g.signal_id = s.id AND g.source_id <> $2::uuid)`,
        record,
      );
      await client.query(
        `UPDATE signals s SET excerpt = NULL, reported = NULL WHERE s.workspace_id = $1
         AND EXISTS (SELECT 1 FROM signal_sightings g WHERE g.signal_id = s.id AND g.source_id = $2::uuid)`,
        record,
      );
      await client.query('DELETE FROM signal_sources WHERE workspace_id = $1 AND id = $2::uuid', record);
    }
    // Kept, so that the next ledger still carries it.
    await client.query(
      `INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id, created_at)
       SELECT $1::uuid, $2::uuid, $3, $4, $5, $6, $7::timestamptz WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = $2::uuid)
       ON CONFLICT DO NOTHING`,
      [removal.id, removal.workspace_id, removal.actor_user_id, removal.action, removal.target_type, removal.target_id, removal.created_at],
    );
  }
  return erased;
}

/** Ends what the backup may hold that was withdrawn after it. Each step is safe to repeat. */
const WITHDRAWN = [
  'DELETE FROM sessions',
  // A pending deletion may have been cancelled after the backup: an Owner asks again.
  'DELETE FROM workspace_deletions',
  'DELETE FROM verifications',
  'DELETE FROM system_mail',
  'UPDATE invitations SET revoked_at = now() WHERE accepted_at IS NULL AND revoked_at IS NULL',
  'UPDATE ownership_offers SET revoked_at = now() WHERE accepted_at IS NULL AND revoked_at IS NULL',
  'DELETE FROM ai_credentials',
  // A lower version would bring a replaced or revoked secret back (R-39), so every one rises past any issued since.
  "UPDATE signal_sources SET webhook_issued_by_id = NULL, webhook_version = webhook_version + 1000 WHERE kind = 'webhook' AND webhook_issued_by_id IS NOT NULL",
  'DELETE FROM webhook_endpoints',
  "UPDATE runners SET revoked_at = now(), revoke_reason = 'revoked_by_member' WHERE revoked_at IS NULL",
  'DELETE FROM runner_pairing_codes',
  'UPDATE demo_mailboxes SET connected = false WHERE connected',
  // A withdrawal made since is lost with the rest, so no earlier permission counts until it is recorded again.
  'UPDATE contact_permissions SET voided_at = now() WHERE voided_at IS NULL AND withdrawn_at IS NULL',
  "UPDATE agents SET status = 'paused' WHERE status = 'running'",
  // A source turned off since the backup is not asked again until a person turns it on.
  "UPDATE signal_sources SET enabled = false WHERE enabled AND kind <> 'manual'",
  'UPDATE ai_providers SET enabled = false WHERE enabled',
  // What the backup shows as not yet sent may have been sent since.
  "UPDATE campaigns SET state = 'paused' WHERE state = 'active'",
  "UPDATE enrollments SET state = 'cancelled', reason = 'restored_backup', job_id = NULL, due_at = NULL WHERE state IN ('queued', 'scheduled', 'sending', 'delivery_unknown')",
  "UPDATE inbox_messages SET send_state = 'blocked', reason = 'restored_backup' WHERE send_state = 'queued'",
];

export interface ReconcileRequest {
  ledger: Ledger | null;
  operator: string;
  reason: string;
  confirm?: boolean;
  /** The operator's statement of what is lost: the ledger's time, or `backup` without one. Needed to apply. */
  acceptLostAfter?: string;
}

/** An hour for the application to start; after that a copy of this database is held like any other. */
const ADOPT = "INSERT INTO installation_state (adopt_until) VALUES (clock_timestamp() + interval '1 hour') ON CONFLICT (id) DO UPDATE SET adopt_until = excluded.adopt_until";

/** For a database that was not restored: after an upgrade from before the check, or when Valkey lost its data. */
export async function adopt(databaseUrl: string, request: { operator: string; reason: string }): Promise<void> {
  if (!request.operator.trim() || !request.reason.trim()) throw new RestoreError('Name the operator and give a reason');
  await transaction(databaseUrl, true, async (client) => {
    await client.query(ADOPT);
    const { rows } = await client.query<{ id: string }>('SELECT id FROM workspaces');
    for (const { id } of rows) {
      await client.query(
        "INSERT INTO operator_audit (id, operator, action, workspace_id, user_id, reason) VALUES ($1, $2, 'operator.restore.adopted', $3, '-', $4)",
        [randomUUID(), request.operator.trim(), id, request.reason.trim()],
      );
    }
  });
}

export async function reconcile(databaseUrl: string, request: ReconcileRequest) {
  if (!request.operator.trim() || !request.reason.trim()) throw new RestoreError('Name the operator and give a reason');
  const taken = request.ledger;
  if (taken && (!Date.parse(taken.takenAt) || LISTS.some((list) => !Array.isArray(taken[list])))) {
    throw new RestoreError('This ledger is incomplete or from another version. Take it with the same release as this command.');
  }
  const acknowledge = taken?.takenAt ?? 'backup';
  if (request.confirm === true && request.acceptLostAfter !== acknowledge) {
    throw new RestoreError(taken
      ? `Whatever was erased, blocked or withdrawn after ${acknowledge} comes back. Accept that with --accept-lost-after ${acknowledge}`
      : 'Without a ledger, everything erased, blocked, removed or changed since the backup comes back. Accept that with --accept-lost-after backup');
  }
  return transaction(databaseUrl, request.confirm === true, async (client) => {
    if (taken) {
      const { rows: [latest] } = await client.query<{ at: Date | null }>("SELECT max(created_at) AS at FROM audit_logs WHERE action NOT LIKE 'operator.%'");
      if (latest?.at && latest.at.getTime() > Date.parse(taken.takenAt)) throw new RestoreError('This ledger is older than the backup: it misses changes the database already holds');
    }
    let erased = 0;
    let blocked = 0;
    let passwords = 0;
    let deletedWorkspaces: Array<{ id: string; name: string }> = [];
    let memberships = { removed: 0, demoted: 0, keptOwners: [] as Array<{ workspaceId: string; email: string }> };
    if (taken) {
      deletedWorkspaces = await deleteWorkspaces(client, taken);
      for (const entry of taken.suppressions) {
        const added = await client.query(
          `INSERT INTO suppression_entries (id, workspace_id, kind, value, hash, key_id, created_by_id, created_at)
           SELECT $1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::timestamptz WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = $2::uuid)
           ON CONFLICT DO NOTHING`,
          [entry.id, entry.workspace_id, entry.kind, entry.value, entry.hash, entry.key_id, entry.created_by_id, entry.created_at],
        );
        blocked += added.rowCount ?? 0;
        // An erasure takes the address off the entry it already had.
        if (entry.value === null) {
          await client.query('UPDATE suppression_entries SET value = NULL WHERE workspace_id = $1 AND kind = $2 AND hash = $3', [entry.workspace_id, entry.kind, entry.hash]);
        }
      }
      erased = await removeAgain(client, taken);
      memberships = await reduceMemberships(client, taken);
      passwords = await keepPasswords(client, taken);
      await tighten(client, taken);
    }
    for (const statement of WITHDRAWN) await client.query(statement);
    await client.query(ADOPT);
    const { rows: workspaces } = await client.query<{ id: string }>('SELECT id FROM workspaces');
    for (const { id } of workspaces) {
      await client.query("INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id) VALUES ($1, $2, NULL, 'operator.restore.reconciled', 'workspace', $3)", [randomUUID(), id, id]);
      await client.query(
        "INSERT INTO operator_audit (id, operator, action, workspace_id, user_id, reason) VALUES ($1, $2, 'operator.restore.reconciled', $3, '-', $4)",
        [randomUUID(), request.operator.trim(), id, request.reason.trim()],
      );
    }
    // A member removed since the backup is back: a person has to look.
    const { rows: owners } = await client.query<{ workspaceId: string; role: string; email: string }>(
      `SELECT m.workspace_id AS "workspaceId", m.role::text AS role, u.email FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.role::text IN ('owner', 'admin') ORDER BY 1, 2, 3`,
    );
    return { applied: request.confirm === true, acknowledge, ledgerTakenAt: taken?.takenAt ?? null, erased, blocked, passwords, memberships, deletedWorkspaces, owners };
  });
}

const USAGE = `usage: restore ledger > <file>
       restore reconcile (--ledger <file> | --no-ledger) --operator <name> --reason <text> [--confirm --accept-lost-after <time|backup>]
       restore adopt --no-restore-happened --operator <name> --reason <text>`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { ledger: { type: 'string' }, 'no-ledger': { type: 'boolean' }, operator: { type: 'string' }, reason: { type: 'string' }, confirm: { type: 'boolean' }, 'accept-lost-after': { type: 'string' }, 'no-restore-happened': { type: 'boolean' } },
    });
    const url = requireEnv(process.env, 'MIGRATION_DATABASE_URL');
    if (positionals[0] === 'ledger') {
      process.stdout.write(JSON.stringify(await ledger(url)));
    } else if (positionals[0] === 'adopt' && values['no-restore-happened']) {
      await adopt(url, { operator: values.operator ?? '', reason: values.reason ?? '' });
      console.log('Accepted as it is. The application goes on within a few seconds.');
    } else if (positionals[0] === 'reconcile' && (values.ledger === undefined) === (values['no-ledger'] === true)) {
      const taken = values.ledger ? (JSON.parse(readFileSync(values.ledger === '-' ? 0 : values.ledger, 'utf8')) as Ledger) : null;
      const result = await reconcile(url, { ledger: taken, operator: values.operator ?? '', reason: values.reason ?? '', confirm: values.confirm, acceptLostAfter: values['accept-lost-after'] });
      console.log(JSON.stringify(result, null, 2));
      if (!result.applied) console.log(`Dry run, nothing changed. To apply, repeat with --confirm --accept-lost-after ${result.acknowledge}`);
      if (!taken) console.log('No ledger: erasures, blocklist entries, removed members, deleted records and changed passwords since the backup are NOT applied. Do not use the installation until they are.');
    } else {
      throw new RestoreError(USAGE);
    }
  } catch (error) {
    console.error(error instanceof RestoreError ? error.message : 'Failed; nothing was changed');
    process.exitCode = 1;
  }
}
