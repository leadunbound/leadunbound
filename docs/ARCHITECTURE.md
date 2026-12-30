# Architecture

## Stack
A TypeScript monorepo (pnpm workspaces): a Next.js, React and Tailwind web app using native HTML components, a NestJS REST API, PostgreSQL through Prisma, a BullMQ queue on Valkey, a separate worker, an optional local agent runner, Caddy at the edge and Docker Compose. Authentication is Better Auth, with NestJS as the only session authority and same-origin cookies.

## Layout
| Path | Holds |
|---|---|
| `apps/web` | Screens; no business logic and no secrets |
| `apps/api` | REST API under `/api/v1`: sessions, permissions, workspace isolation |
| `apps/worker` | Fetching, AI tasks, sending, inbox and retention jobs |
| `apps/local-agent-runner` | Runs an operator's own CLI tool, one locked-down container per job |
| `packages/database` | Schema, migrations, tenancy helpers, operator commands |
| `packages/auth`, `packages/shared`, `packages/ai-gateway` | Authentication, shared rules, provider adapters |
| `infrastructure` | Edge proxy configuration |
| `tests` | Unit, integration, isolation and browser tests, with synthetic fixtures |

Domain code does not import provider implementations; the applications inject adapters.

## Tenancy and database roles
The application authorizes each request and PostgreSQL row-level security enforces it again. A migration role owns the schema. The API and worker roles own nothing and cannot bypass row-level security. The tenant context is set per transaction after membership is checked, and tenant references use composite keys that include the workspace. See the [security design](SECURITY.md) for what this does and does not protect against.

## Edge proxy
The Caddy edge is the only published service. It sends `/api` to the API and everything else to the web app, and writes `X-Forwarded-For`, which the API believes only from `TRUSTED_PROXIES`. For TLS see [HTTPS](HTTPS.md).

## API first
Every business operation is a versioned, workspace-scoped API operation with a typed schema, and lists are paginated. Business logic belongs in services that controllers call; some early controllers still hold their own logic.

## Main workflow
Signal intake → evidence validation → identity resolution and deduplication → ICP matching and scoring → human review → message draft and an immutable approved version → eligibility check and explicit campaign activation → queue → send guard → test mailbox → inbound events → stop pending work → reply draft and reports.

AI output never triggers sending. Jobs have durable identifiers, idempotency keys and bounded retries; an uncertain send result is reconciled before any retry. Times are stored in UTC and shown in the workspace's time zone. A campaign belongs to at most one agent, and an agent has at most one campaign.

## AI gateway and runner
Providers are configured per workspace with declared capabilities; every response is validated against a schema, and there is no automatic fallback to another provider. See [AI providers](AI_PROVIDERS.md).

## Hosting
Self-hosted. It needs no cloud service, sends no telemetry and never calls a billing service. Managed hosting is not built.
