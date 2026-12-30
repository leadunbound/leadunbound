# Credential encryption keys

AI provider keys are stored with envelope encryption. Each stored key is encrypted with its own AES-256-GCM data key, and that data key is wrapped with an RSA-3072 public key (OAEP, SHA-256). The ciphertext is bound to its workspace, provider, row and version, so it cannot be moved to another row.

| Value | Held by | Use |
|---|---|---|
| `CREDENTIALS_PUBLIC_KEY` | `api` | encrypt |
| `CREDENTIALS_PRIVATE_KEY` | the operator and `worker` | decrypt |

Neither key is stored in the database. The API never needs the private key: do not give it one.

## Setting up
A new installation: `node scripts/init-env.mjs` writes both values to `.env`.
An existing installation: generate a pair into a file only you can read, add its two lines to `.env`, then delete the file:

```sh
(umask 077; set -C; node scripts/credential-keys.mjs > credential-keys.new)
docker compose up -d --force-recreate api worker
```

`set -C` refuses to overwrite an existing file, which would keep that file's permissions. The script prints the private key, so never run it where output is logged or recorded. `docker compose restart` does not read a changed `.env`; recreate the service. Without a public key the API starts and answers `credentials_unavailable` when a key is submitted. A public key that cannot be read, or is not RSA of 3072 to 8192 bits, stops the API from starting; the same private key stops the worker. Without a private key the worker starts and fails tasks that need a stored key (`credential_unreadable`). Startup cannot tell whether you hold the matching private key.

## Backup
Back up the private key separately from database backups, and restrict who can read `.env`. A database backup together with the private key discloses every stored provider key. Without the private key the stored keys cannot be recovered: enter them again.

After restoring an older database, stored keys and provider version counters are those of the backup: a key revoked or replaced since then is back. Revoke such keys again, and enter current ones. A version check therefore does not detect a restore.

## Rotating the key pair
1. Generate a new pair into a protected file as above. Keep the old private key: you need both until step 4.
2. Replace **both** `CREDENTIALS_PUBLIC_KEY` and `CREDENTIALS_PRIVATE_KEY` in `.env` with the new pair, so the file never holds halves of two pairs. Back up the new private key, and run `docker compose up -d --force-recreate api worker`. The worker holds one private key, so tasks using a key not yet replaced fail until step 3 is done.
   This prints the `key_id` of the private key now in `.env`:

   ```sh
   grep '^CREDENTIALS_PRIVATE_KEY=' .env | cut -d= -f2- | base64 -d | openssl pkey -inform DER -pubout -outform DER | openssl dgst -sha256 -r | cut -c1-32
   ```
3. Replace each provider key through the API. Each replacement names the provider's current `version` (a 409 reports it) and is encrypted with the new pair. Confirm it: the replaced rows must show the `key_id` printed in step 2.

   ```sh
   docker compose exec postgres psql -U postgres -d osp -c "SELECT key_id, count(*) FROM ai_credentials GROUP BY key_id"
   ```

   If a replaced row shows another `key_id`, the service holds a different public key: do not destroy any private key.
4. Destroy the old private key only when that query lists no old `key_id`, and no backup you would restore from holds one.

If the private key may have been disclosed, rotate as above and also revoke every provider key at the provider: re-encrypting does not protect a key that was already exposed.

## Limits
Encryption protects stored rows. It does not protect a key while the API handles the request that submits it, and it does not stop someone with the API's database credentials from replacing or deleting stored keys ([known limitations](KNOWN-LIMITATIONS.md)).

## Webhook signing key
`WEBHOOK_SIGNING_KEY` (at least 32 characters) is the master key of the signed webhook. Each source's secret is derived from it, the workspace, the source and a version; no secret is stored. Only `api` has it. `node scripts/init-env.mjs` writes it for a new installation; for an existing one, add `WEBHOOK_SIGNING_KEY=` followed by the output of `openssl rand -hex 32` to `.env` and recreate `api` (`docker compose up -d --force-recreate api`). Without it no secret is issued and every webhook request is refused. A shorter one stops the API from starting.

### Backup
Back it up as the other keys: apart from database backups, encrypted, readable only by the operators, never printed where output is recorded. Without it the secrets senders hold stop working; set a new key and issue new secrets. After restoring an older database, source versions are those of the backup, so **a secret revoked or replaced since then works again**: rotate or revoke each webhook source after a restore.

### Changing the master key
A change ends every webhook secret of every workspace at once; there is no overlap period. Plan for senders to be refused until each source has a new secret.
1. Set the new value in `.env` and recreate `api`.
2. An Owner or Admin issues a new secret for each webhook source and gives it to its sender.
To rotate one source only, issue a new secret for it; the master key stays.

### Compromise
Whoever has this key and knows a workspace and source identifier can compute that source's current secret and send signals and contacts into it that look authentic; versions are small numbers and give no protection. It does not let them read anything, and it does not reach provider keys or the blocklist. If it may have been disclosed: change the key at once (above), then review what arrived by webhook since the possible disclosure (records with origin `webhook`, and the audit log) and delete what you cannot vouch for. Rotating a single source does not help, because new secrets are derived from the same key.

## Blocklist key
`SUPPRESSION_HASH_KEY` (at least 32 characters) keys the hashes of blocklist entries. Only `api` has it. `node scripts/init-env.mjs` writes it for a new installation; for an existing one, add `SUPPRESSION_HASH_KEY=` followed by the output of `openssl rand -hex 32` to `.env` and recreate `api`. Without it the blocklist refuses to check or add.

### Backup
Back up `.env`, or the key alone, when you set it and before any change to the host:

- Keep the copy apart from database backups, encrypted, readable only by those who operate the installation (a password manager or secrets vault, not a ticket, chat or repository).
- Never print it where output is logged or recorded.
- After restoring a database, restore the key that was in use when it was backed up, and check that adding a blocklist entry succeeds.

Do not change the key: entries made with the old one, above all those left by erasure, cannot be hashed again. If it is missing or differs, checking and adding answer `blocklist_unavailable` and nothing passes unchecked. Entries left by erasure cannot be removed, so the only recovery is the backed-up key. The key together with a database copy lets someone test whether a given address is listed.
