# Configuration
Settings are environment variables in `.env`, created by `node scripts/init-env.mjs` from [`.env.example`](../.env.example). Never commit `.env`. After changing it run `docker compose up -d --wait`.

## Secrets (generated)
| Variable | Use |
|---|---|
| `POSTGRES_PASSWORD`, `MIGRATION_DB_PASSWORD`, `APP_DB_PASSWORD`, `WORKER_DB_PASSWORD` | Database roles; letters and digits only |
| `VALKEY_PASSWORD` | Queue |
| `BETTER_AUTH_SECRET` | Sessions; changing it signs everyone out |
| `CREDENTIALS_PUBLIC_KEY`, `CREDENTIALS_PRIVATE_KEY` | Encrypt stored AI provider keys ([keys](CREDENTIAL-KEYS.md)) |
| `SUPPRESSION_HASH_KEY` | Blocklist hashes; never change it |
| `WEBHOOK_SIGNING_KEY` | Derives incoming webhook secrets |

## Address and network
| Variable | Default | Use |
|---|---|---|
| `APP_URL` | `http://localhost:3000` | Exactly the address typed in the browser |
| `WEB_PORT` | `3000` | Loopback port of the edge |
| `OSP_SUBNET`, `OSP_IP_RANGE`, `EDGE_IP` | `172.31.250.0/24`, `…128/25`, `….2` | Internal Docker network; change together |
| `SITE_DOMAIN`, `TLS_DIRECTIVE`, `HTTPS_PORT`, `HTTP_PORT`, `HTTPS_BIND` | | With `compose.https.yaml` ([HTTPS](HTTPS.md)) |
| `OSP_IMAGE`, `OSP_MIGRATE_IMAGE` | `open-sales-platform:local`, `…-migrate:local` | Image tags |
| `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` | | Standard Docker Compose settings |

## Optional capabilities (all off by default)
| Variable | Use |
|---|---|
| `AI_ENDPOINTS_FILE` | Operator-approved local or compatible AI endpoints ([providers](AI_PROVIDERS.md#operator-endpoints)) |
| `TED_LIVE_ENABLED`, `ENRICHMENT_LIVE_ENABLED`, `ENRICHMENT_DAILY_LIMIT` | Live source requests; `ENRICHMENT_LIVE_ENABLED` covers analysing your own website and reading company websites. Off, no request is made. Not verified against live services |
| `OUTBOUND_WEBHOOKS_ENABLED` | Signed outgoing webhooks |
| `TEST_MAIL_HOST`, `TEST_MAIL_SMTP_PORT`, `TEST_MAIL_IMAP_PORT`, `TEST_MAIL_USER`, `TEST_MAIL_PASSWORD` | A test mail server on a private network |
| `SYSTEM_MAIL_*` | Account email through your SMTP server ([email](EMAIL.md)) |
| `CAMPAIGN_MAIL_*`, `CAMPAIGN_SMTP_*`, `CAMPAIGN_IMAP_*`, `MAILBOX_EXTERNAL_ENABLED` | Campaign mailbox over TLS; leave off ([email](EMAIL.md)) |

The API, worker and migration containers receive their database and queue addresses from `compose.yaml`; you do not set them.
