# Changelog

## 0.1.0 — unreleased
Initial publication of the source code. Experimental alpha; no release has been approved.

- Self-hosted workspaces with roles, database row-level security and audit.
- Company knowledge, ideal customer profiles, signal intake, contacts, blocklist, scoring and review.
- Human-approved outreach with a deterministic send guard, limited to test mailboxes and synthetic recipients.
- Inbox, reply and bounce handling, reports, signed webhooks.
- AI gateway and local agent runner, verified against fakes only.
- Docker Compose deployment, backup and restore tooling.

## Unreleased
- The local agent runner has Claude Code and Codex CLI adapters, tested against a stand-in only. Neither can be enabled.
- A fetch refused because its agent run passed the time limit now records `time_limit`, not `run_cancelled`.
- "Analyse website" now follows `ENRICHMENT_LIVE_ENABLED`, as company website reading does: off by default, and the worker checks it too. Set it to `true` to keep analysing your own website.
- A form can no longer be sent before its page is ready, which would have put what was typed, passwords included, in the address.
- Public repository preparation: support page, clearer limitations and supported platform, Dependabot configuration, pinned workflow actions.
- Lint tooling: `minimatch` updated to 11.0.31 in the lockfile for GHSA-p9q2-3w37-w9wr (moderate, CPU denial of service).
- Text rules that read imported and inbound text now take time in proportion to its length.
