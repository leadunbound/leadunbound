# Operator recovery of workspace ownership
For self-hosted installations, when an Owner is absent, inaccessible or hostile and no remaining Owner can solve it in the application.

## Who may run it
Whoever administers the server and its database. There is no HTTP route. The command needs the migration database connection; the API and worker roles cannot use it.

## Before running it
1. Confirm the requester's identity and authority through a channel independent of the application (for example in person, or the organization's own records). The application cannot do this for you.
2. Record who authorized it. Put a ticket or decision reference in `--reason`, without personal data.
3. Take a database backup if you can. See [backup and restore](BACKUP-RESTORE.md).

## Confirm who controls the account
An email address does not prove anything: an address is not verified by default, so whoever held an invitation link could have created an account under any unused address, including the intended successor's. Before a `grant`:
1. Run the dry run. It prints the account identifier and creation date.
2. Have the successor sign in while you watch, or over a channel you trust, with a password only they have chosen, and open `<APP_URL>/api/v1/me`. `user.id` must equal the printed identifier.
3. If they cannot sign in, the password is disputed or someone else knows it: **do not grant**. Use password reset only where [account email](EMAIL.md) works.

## Commands
Run each first without `--confirm`: it prints what would change and changes nothing. To apply, repeat it with `--confirm` and the printed account identifier. Never paste text taken from the application, such as a workspace name, into a shell command.

```sh
docker compose run --rm migrate \
  node packages/database/dist/recover-owner.js grant \
  --workspace <uuid> --email <address> --operator <your name> --reason <reference> \
  --confirm <account id>
```

| Action | Effect |
|---|---|
| `grant` | Makes an existing account an Owner, adding it to the workspace if needed |
| `revoke` | Demotes an Owner to Member |
| `remove` | Removes an Owner from the workspace |

To transfer ownership away from a hostile or absent Owner: `grant` the successor, have them sign in again and check that they see themselves as Owner, and only then `revoke` or `remove` the previous Owner. The command refuses any step that would leave no Owner. Review the other Owners and Admins too: a hostile Owner may have added accounts.

## What it records and ends
- A row in `operator_audit` (operator, action, workspace, account id, reason, time). Runtime roles cannot read or change it, and it survives workspace deletion.
- An entry in the workspace audit log with no user as actor.
- Pending ownership offers and invitations made by or for that account in the workspace are revoked.
- Every action ends all sessions of that account, in every workspace. It first waits for that account's requests already running, and a sign-in already checking the password is refused; the person signs in again afterwards. A dry run takes no lock. If the command reports that other work held a lock (it waits up to 30 seconds for each), nothing changed: run it again.

## Limits
- It cannot reset a password or create an account. Password reset by email has been tested only against a test mail server.
- Owners are not notified. Tell them yourself.
- A person with database administrator access can always change data without this command and without a record.

## Purging a workspace at once
Owners delete a workspace in the application, which takes seven days. For an erasure request that cannot wait, run the command without `--confirm` to see what would go, then with the exact workspace name. It cannot be undone, and it skips the second Owner's approval: confirm the requester's authority as above.

```sh
docker compose run --rm -T migrate node packages/database/dist/purge-workspace.js \
  --workspace <uuid> --operator <your name> --reason <reference> [--confirm <workspace name>]
```

It leaves a row in `deletion_audit` (workspace id, operator, reason, time), which runtime roles cannot read or change. Take a new ledger afterwards, so that a restore does not bring the workspace back.
