# Installing LeadUnbound

Version 0.1.0, experimental alpha. **Read [known limitations](KNOWN-LIMITATIONS.md) and [release gates](RELEASE-GATES.md) first:** it is for local evaluation with synthetic data, not for real people's data or outreach.

## Requirements
Linux with Docker Engine and Compose 2.24.4 or later, and Node 24 to run the setup scripts. Verified on linux/amd64. No platform cloud service and no telemetry.

## First start
```sh
git clone https://github.com/leadunbound/leadunbound.git && cd leadunbound
node scripts/init-env.mjs                 # writes .env with new secrets; never overwrites one
docker compose up -d --build --wait
docker compose exec api node apps/api/dist/bootstrap-token.js
```
Open <http://localhost:3000/setup> with the printed token. If the port or the internal network range is taken, change `WEB_PORT` and `APP_URL`, or the three network values, in `.env`.

**Back up `.env` now**, apart from the database: it holds the keys ([keys](CREDENTIAL-KEYS.md), [backup](BACKUP-RESTORE.md)).

For a networked installation set up [HTTPS](HTTPS.md).

## Health
`docker compose ps` shows each service's health. `GET /api/v1/health/live` answers when the API runs, `/api/v1/health/ready` when it can use a migrated database. `node scripts/diagnostics.mjs > diagnostics.json` writes a report without secrets or records, to pass on when asking for help.

## Demo data
```sh
DEMO_EMAIL=<your account> DEMO_PASSWORD=<its password> node scripts/seed-demo.mjs http://localhost:3000
```
Adds a "DEMO workspace" with synthetic records. It sends nothing.

## What is off until you turn it on
| Capability | State in this version |
|---|---|
| Real campaign and reply email | **Cannot be sent.** They reach only a local or private test mail server (`TEST_MAIL_*`, for example GreenMail) |
| Account email (password reset, verification) | Off. Can be sent through your own SMTP server after its test is authorized ([email](EMAIL.md)) |
| Sending | Only inside each workspace's sending window: Monday to Friday, 09:00 to 17:00 by default, once a time zone is set |
| Live TED requests, website reading (your own and companies') | Off (`TED_LIVE_ENABLED`, `ENRICHMENT_LIVE_ENABLED`); read the notes in `.env.example` before changing |
| Outgoing webhooks | Off (`OUTBOUND_WEBHOOKS_ENABLED`) |
| AI providers | None configured. A local Ollama or compatible server is named in the file `AI_ENDPOINTS_FILE` ([providers](AI_PROVIDERS.md#operator-endpoints)); no real hosted provider has been verified |
| Local CLI runner | Your own CLI only, on a host you control ([runner](AI_PROVIDERS.md#local-agent-runner)). Vendor CLI adapters cannot be enabled |

## Upgrading, backups, recovery
[Configuration](CONFIGURATION.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Backup, restore and upgrade](BACKUP-RESTORE.md) · [Ownership recovery](OPERATOR-RECOVERY.md) · [Third-party licences](THIRD-PARTY.md). For a tagged build run `node scripts/release-check.mjs` and set `OSP_IMAGE` and `OSP_MIGRATE_IMAGE` in `.env` to the tags it prints in `release/manifest.json`.
