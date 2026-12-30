# Troubleshooting
First look: `docker compose ps`, `docker compose logs <service>` and `node scripts/diagnostics.mjs` (no secrets or records; read it before sharing).

| Symptom | Cause and fix |
|---|---|
| Compose stops with `run node scripts/init-env.mjs` | There is no `.env` |
| `port is already allocated` | Change `WEB_PORT` and `APP_URL` together |
| `Pool overlaps with other one on this address space` | Change `OSP_SUBNET`, `OSP_IP_RANGE` and `EDGE_IP` together |
| Sign-in or forms are refused | `APP_URL` must equal the address in the browser |
| Every page answers 503 `restore_hold` | The database is behind its restore marker. See [backup and restore](BACKUP-RESTORE.md#the-restore-hold) |
| "Too many attempts" | A rate limit; wait a minute |
| Nothing is sent | No sending window time zone, no approval, campaign paused, or recipient not allow-listed. The screen names the reason |
| Blocklist answers `blocklist_unavailable` | `SUPPRESSION_HASH_KEY` is missing or differs |
| Provider key answers `credentials_unavailable` | `CREDENTIALS_PUBLIC_KEY` is missing ([keys](CREDENTIAL-KEYS.md)) |
| Integration tests fail to import `@osp/worker` | Run `pnpm build` first |

`docker compose down -v` **deletes all data**; do not use it to fix a problem in an installation you care about.
