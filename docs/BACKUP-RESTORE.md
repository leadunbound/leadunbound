# Backup, restore, upgrade

Commands run in the installation's folder. `scripts/rehearse-restore.mjs` rehearses the restore on a disposable stack.

## What to back up
| What | How | Note |
|---|---|---|
| Database | `docker compose exec -T postgres pg_dump -U postgres -Fc osp > osp-<date>.dump` | Holds personal data: encrypt it, restrict it, and delete it within 30 days past the retention periods |
| Ledger | `docker compose run --rm -T migrate node packages/database/dist/restore.js ledger > ledger-<date>.json` | What was taken away: erasures, deletions, blocklist entries, workspaces and memberships as they are, shortened retention, and the password hashes of accounts that changed theirs. No address. **Protect it like a backup**, take it often and keep it apart from the dumps |
| `.env` | Copy it | Without the same keys, the blocklist matches nothing and stored provider keys cannot be read ([keys](CREDENTIAL-KEYS.md)). Keep it apart from the database |

Valkey holds queued work and the installation's restore marker. Do **not** back it up together with the database: see the hold below.

## The restore hold
The database counts up and Valkey keeps the same number. If the database is ever behind it, is another database, or the marker is gone, the installation is **held**: the API answers 503 `restore_hold` to everything but the health checks, and the worker sends, receives and deletes nothing. Restoring by the steps below ends the hold.

**It cannot notice** PostgreSQL and Valkey being rolled back together (a snapshot of the whole host or of both volumes), or a restore that loses only the last few seconds. After any such rollback, treat the database as restored: stop the application, flush Valkey and reconcile.

If the marker was lost and **no database was restored** (for example the Valkey volume was recreated, or this is the first upgrade to a version with the hold):
```sh
docker compose run --rm -T migrate node packages/database/dist/restore.js adopt \
  --no-restore-happened --operator <your name> --reason <reference>
```
The running application accepts the database within seconds; the command is valid for an hour. Never use it after a restore.

## Restore safety procedure
The hold cannot see everything, so safety must not depend on it. This adds no code: it is three habits and the restore steps below. **This remains a limitation**: the procedure relies on the operator, and changes made after the last ledger are not recoverable from it.

**1. Keep the ledger where no restore of this machine reaches it.** Another machine or storage with its own credentials, not a volume, disk or snapshot group of this server, and ideally one this server can add to but not rewrite. Every 15 minutes, for example from a script run by cron:
```sh
#!/bin/sh
set -eu
cd /path/to/installation
tmp=$(mktemp)
trap 'rm -f "$tmp" "$tmp.age"' EXIT
docker compose run --rm -T migrate node packages/database/dist/restore.js ledger > "$tmp"
# Encrypt to a key whose private half is not on this server (age and scp are examples).
age -r "<recipient>" -o "$tmp.age" "$tmp"
scp -q "$tmp.age" "ledger@<other-host>:ledger-$(date -u +%Y%m%dT%H%MZ).json.age"
```
Alert if no new file arrives for an hour. Delete ledgers with the dumps they cover.

**2. Keep a record outside the application** of erasure and blocking requests, opt-outs received by email, and removals of staff, with their times. It is the only source for what happened after the last ledger.

**3. After restoring or rolling back anything** (dump, volume, disk or whole-server snapshot), even if the application looks normal:
1. Start the machine **with its network disconnected**. The services restart by themselves and the hold may not engage.
2. `docker compose stop edge web api worker`
3. Flush Valkey (step 6 below). This alone puts the installation on hold.
4. Reconcile with the newest ledger from the other machine (steps 7 and 8). Do not take a ledger from the restored database: it describes the past.
5. Apply by hand, from the record of habit 2, everything later than that ledger's `takenAt`.
6. Reconnect the network and start. Record contact permissions again only after checking them against the same record.

**What remains at risk:** an operator who skips step 1 or 3; a change in the minutes after the last ledger that the record of habit 2 also misses (a one-click opt-out, a password change); a ledger store that shares a fate with the server. Reconciling ends every contact permission, so a lost opt-out sends nothing until a permission is recorded again. The application does not itself keep a marker or change journal off the server. The flush and reconcile steps are rehearsed by `scripts/rehearse-restore.mjs`; the off-server copy, the network isolation and a whole-server rollback are **not** rehearsed.

## Restore
A restored backup brings back what was erased, blocked, revoked or removed after it was taken. **Do all the steps before the application is started.**

1. If the old database can still be read, take a fresh ledger now. Otherwise use your newest one.
2. `docker compose stop edge web api worker`
3. On a new server: `docker compose up -d --wait postgres valkey`, then `docker compose run --rm provision`.
4. `docker compose exec -T postgres sh -c 'dropdb -U postgres --force osp && createdb -U postgres osp'`
5. `docker compose exec -T postgres pg_restore -U postgres -d osp --exit-on-error < osp-<date>.dump`
6. `docker compose exec -T valkey sh -c 'valkey-cli -a "$VALKEY_PASSWORD" --no-auth-warning flushall'`
7. `docker compose run --rm migrate`
8. Dry run, then again with `--confirm`:
   ```sh
   docker compose run --rm -T migrate node packages/database/dist/restore.js reconcile \
     --ledger - --operator <your name> --reason <reference> < ledger-<date>.json
   ```
   The dry run prints the time after which changes are lost. Applying needs it: add `--confirm --accept-lost-after <that value>`. A ledger older than the backup is refused.
9. `docker compose up -d --wait`

Reconciling only ever takes away. With a ledger it removes again what was erased or deleted since the backup (contacts, signals, companies, sources, workspaces), with what AI tasks were given about erased people; restores blocklist entries; removes members and lowers roles; keeps passwords set since the backup; and keeps shortened retention periods and "local only". It also drops pending workspace deletions, which may since have been cancelled: an Owner asks again. With or without a ledger it ends all sessions, open invitations and ownership offers, AI provider keys, webhook secrets and endpoints, runners, the test mailbox connection and every contact permission; turns AI providers and sources off; pauses agents and campaigns and cancels everything not shown as sent. Record permissions again only after checking that none was withdrawn.

**Then, by hand:**
- Read the printed `deletedWorkspaces`, `memberships` and Owners and Admins. `keptOwners` names Owners the ledger no longer has but who could not be removed without leaving a workspace with none ([recovery](OPERATOR-RECOVERY.md)).
- A ledger older than a change does not know it. Apply by hand what happened after the ledger was taken.
- Enter provider keys, webhook secrets and runners again. Check eligibility policies and sending windows, which are those of the backup.
- Other edits made after the backup (contact corrections, company knowledge, settings, lead review decisions) are gone.

**Without a ledger** (`--no-ledger`), everything erased, deleted, blocked, removed or changed after the backup is back. Apply it by hand from your privacy-request and staffing records before anyone uses the installation or anything is sent. Opt-out links in messages sent after the backup no longer work.

## Upgrade and rollback
1. Take a database dump and a ledger.
2. Get the new version, then `docker compose build && docker compose up -d --wait`. The `provision` and `migrate` steps run first; the application starts only if they succeed.
3. **The first upgrade to a version with the restore hold starts held:** run `restore adopt` (above).
4. Check sign-in and `docker compose ps` (every service healthy).

Upgrading from before sending windows existed: no workspace has one, so nothing is sent until an Owner or Admin sets the time zone (Settings, test sender).

**Rollback** is restoring the dump from step 1 with the earlier version, as above. Migrations are not reversed in place. The one exception, session protection, has its own scripts in `packages/database/prisma/rollback/`.
