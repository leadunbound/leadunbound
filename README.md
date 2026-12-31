<picture><source media="(prefers-color-scheme: dark)" srcset="docs/brand/leadunbound-mark-dark.svg"><img src="docs/brand/leadunbound-mark-light.svg" alt="" width="56"></picture>

# LeadUnbound

**Own your pipeline.** Your agents. Your AI. Your data.

Open-source, self-hosted AI sales intelligence and human-approved outreach.

Website: <https://leadunbound.xyz>

> [!WARNING]
> **Experimental alpha. Not production-ready.**
> Use synthetic data only; do not enter real or sensitive personal data, and do not expose an installation to the internet. No campaign email can reach a real recipient, no hosted AI provider has been verified, and live data sources are off. There has been no independent security review and no legal review. No version is supported.

## Who it is for
Developers and technical operators who want to evaluate or help build sales tooling that they run themselves. It is not yet for sales teams working with real prospects.

## What it does
- Keeps your company knowledge and ideal customer profiles.
- Collects business signals from sources you authorize, with their evidence.
- Scores and explains leads for a person to review.
- Holds every outgoing message until a person approves that exact version.
- Stops a sequence on a reply, and honours blocklists and unsubscribe requests.
- Records who did what. No telemetry and no required cloud service.

## State of each part
| State | Parts |
|---|---|
| Implemented and tested with synthetic data | Accounts, workspaces and roles; knowledge and profiles; signal intake by hand, CSV and signed webhook; contacts, blocklist, review and scoring; campaigns, approval and send guard; inbox, reports and audit; backup and restore |
| Simulated or tested against fakes only | AI providers, mail delivery and inbox, sender domain checks |
| Built but disabled | Live TED, RSS and website reading (your own site and companies'); campaign mailbox to a real server; account email; outgoing webhooks |
| Planned | Claude Code, Codex and Grok CLI adapters; managed hosting ([roadmap](ROADMAP.md)) |
| Outstanding before production | [Release gates](docs/RELEASE-GATES.md) and [known limitations](docs/KNOWN-LIMITATIONS.md) |

It does not yet find businesses or contacts by itself: companies arrive as signals, by hand or by CSV ([roadmap](ROADMAP.md)).

## Data ownership and privacy
You run the whole stack. Data stays in your own PostgreSQL database, there is no telemetry, and nothing leaves unless you configure a destination ([privacy notes](docs/PRIVACY.md)). Self-hosting does not by itself make processing lawful: you are the controller of what your installation holds.

No message is sent until an Owner or Admin approves that exact version and activates the campaign. Editing a message removes its approval.

## Quick start
**Verified on:** Linux x86_64 (amd64). arm64 has not been verified on the current code. macOS and Windows are not supported hosts.
**Requirements:** Docker Engine, Compose 2.24.4 or later, and Node 24.

```bash
git clone https://github.com/leadunbound/leadunbound.git
cd leadunbound
node scripts/init-env.mjs
docker compose up -d --build --wait
docker compose exec api node apps/api/dist/bootstrap-token.js
```

Open <http://localhost:3000/setup> with the printed token. Keep the generated `.env` private and backed up: it holds the keys. `docker compose down` stops the stack; adding `-v` **deletes all data**.

## Architecture
```
browser ── edge (Caddy) ── web (Next.js) ── api (NestJS) ── PostgreSQL (row-level security)
                                              │                  │
                                              └── Valkey queue ── worker ── mail, sources, AI (off or test-only)

your own host ── local agent runner (optional, outbound connection to the api)
```
Model output never acts by itself: permissions, approval, eligibility and suppression are enforced in code.

## Documentation
| | |
|---|---|
| Run it | [Installation](docs/INSTALL.md) · [Configuration](docs/CONFIGURATION.md) · [HTTPS](docs/HTTPS.md) · [Email](docs/EMAIL.md) · [Demo](docs/DEMO.md) |
| Operate it | [Backup and restore](docs/BACKUP-RESTORE.md) · [Ownership recovery](docs/OPERATOR-RECOVERY.md) · [Keys](docs/CREDENTIAL-KEYS.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) |
| Understand it | [Architecture](docs/ARCHITECTURE.md) · [Security design](docs/SECURITY.md) · [API](docs/CONTRACTS.md) · [AI providers](docs/AI_PROVIDERS.md) · [Eligibility](docs/ELIGIBILITY.md) · [ICP matching](docs/ICP-MATCHING.md) · [Privacy](docs/PRIVACY.md) |
| Work on it | [Contributing](CONTRIBUTING.md) · [Development and testing](docs/TESTING.md) · [Design system](docs/DESIGN-SYSTEM.md) · [Branding](docs/BRANDING.md) |

[Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)

Some internal identifiers begin with `osp`, from the project's earlier working name. They are kept for compatibility ([list](docs/BRANDING.md#identifiers-that-keep-the-older-spelling)).

## Support and security
Questions and bugs: see [support](SUPPORT.md). Never report a vulnerability in a public issue: see the [security policy](SECURITY.md).

## Licence
[GNU Affero General Public License v3.0 only](LICENSE). Third-party components keep their own licences and notices ([third-party licences](docs/THIRD-PARTY.md)).
