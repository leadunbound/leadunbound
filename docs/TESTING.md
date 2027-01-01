# Development and testing
Layout: [architecture](ARCHITECTURE.md). Contribution rules and branches: [CONTRIBUTING](../CONTRIBUTING.md). Write the failing test first when behaviour changes, and report results as they were.

Database tests must run against real PostgreSQL with the runtime roles, never as a superuser or schema owner.
UI changes: browser tests in both themes and at phone width, with automated accessibility rules; these do not replace a manual audit.
Core fixtures: separate tenants A/B, demo source with stable evidence, fake AI provider, fake SMTP/IMAP, simulated duplicate event, suppression/reply race, timeout/cancel and unauthorized runner. Live provider and eligible test recipient smoke tests require explicit approved configuration and never substitute fixture tests. No production send during development.

## Commands
Node 24, pnpm 12.30.1 (`corepack enable`), Docker and the `openssl` command (gateway certificate tests). `.github/workflows/ci.yml` runs the same steps.

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
docker compose -f compose.test.yaml up -d --wait
pnpm test:integration                 # applies the migrations to a fresh database, including upgrade tests
pnpm test:isolation                   # fake CLI, real container engine on this host
OSP_CLI_IMAGES=1 pnpm test:isolation  # also the Claude Code and Codex images against a stand-in; downloads both CLIs, not run in CI
docker compose -f compose.test.yaml down
pnpm licenses:check
pnpm audit:deps                       # needs network
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.30.1 git /repo --redact --no-banner
```

Stack, image contents and browser tests (Linux, Compose 2.24.4+). Use a separate project and a fresh stack with synthetic data. The E2E override places PostgreSQL and Valkey on tmpfs to avoid host disk flush stalls during browser assertions. Restarting either container loses data. Never use this override for a persistent installation. Choose a free loopback port and matching APP_URL in the disposable environment. Run integration and isolation sequentially because both recreate osp_test.

```bash
node scripts/init-env.mjs             # skip if .env exists
export COMPOSE_PROJECT_NAME=osp-browser-test COMPOSE_FILE=compose.yaml:compose.e2e.yaml
docker compose up -d --build --wait
docker compose run --rm --no-deps -T -v "$PWD/scripts:/app/scripts:ro" api node scripts/check-image.mjs runtime
docker compose run --rm --no-deps -T -v "$PWD/scripts:/app/scripts:ro" migrate node scripts/check-image.mjs migrate
pnpm exec playwright install --with-deps chromium
E2E_SETUP_TOKEN=$(docker compose exec -T api node apps/api/dist/bootstrap-token.js | awk 'NR==3{print $1}')
E2E_SETUP_TOKEN="$E2E_SETUP_TOKEN" pnpm test:e2e
docker compose down -v
unset COMPOSE_FILE COMPOSE_PROJECT_NAME E2E_SETUP_TOKEN
```

`E2E_BASE_URL` overrides `http://localhost:3000`. Browser screenshots are written to `test-results/screenshots`. The edge rate-limit check is in the CI workflow (`scripts/check-edge-rate-limit.mjs`). Live provider, mailbox and source tests are not part of any of these; never substitute a fixture test for one.

## Intermittent browser failures
Record each one here. Do not rerun CI until it passes without recording why it failed. CI keeps `test-results` of a failed run for 14 days.

| Seen | Test | What happened | State |
|---|---|---|---|
| 2026-12-31, CI, `65657a5` | `7-signals`, the feed | Reached the 180 s limit inside the theme helper, waiting for a CSS transition to end. The test usually takes under 20 s | Helper now finishes transitions instead of waiting. Why the transition never ended is not known |
| 2026-12-31, CI, `65657a5` | `9-zzzzz-account`, reset request | The confirmation did not appear within 5 s. Seen three times | Fixed: the test typed the address while the sign-in page was still showing, so the reset form stayed empty |
| 2026-12-31, CI, `ae82d61` | `agents`, past its time limit | The run failed with `time_limit`, but its fetch kept `run_cancelled` | Fixed: a product race, not a test fault. A fetch refused while the run was being ended kept `run_cancelled`. Reproduced by holding that write open |
| 2026-12-31, local, `b2ed4a2` | `ai-gateway` unit, certificate for a name | Timed out after 5 s on a loaded host | Open; test not changed. Likely cause: it generates a key and starts three Node processes within the default 5 s. With 30 busy loops added on 10 CPUs the test failed 5 of 5. A script repeating its steps took a median 1.2 s over 30 runs on the host as it was (load average about 8) and 8.3 s over 20 runs with the loops, each connection giving the expected answer. The load at the first failure was not measured |
