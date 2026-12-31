# Roadmap

This is the single development roadmap for LeadUnbound. **Proposed revision for CR-006, awaiting owner approval. No new product feature is built before that approval.** No dates are promised. LeadUnbound stays an experimental alpha.

## Product
An open-source, self-hosted AI sales intelligence platform. Infrastructure, data, models and costs stay under the operator's control, and a person approves what leaves it.

Discovery has two modes, and both feed the same companies, review and export:
- **Signal-based** (original model): events in authorized sources, such as tenders, news and hiring, point to companies.
- **Target-based** (new, CR-006): a person states industry, location and ideal customer profile, and LeadUnbound finds companies it did not know.

## Where the product stands
| State | Meaning | Parts |
|---|---|---|
| Implemented | Works without an outside party; tested with synthetic data | Accounts, roles, workspace isolation; company knowledge and versioned ICPs; signals by hand, CSV and signed webhook; companies and contacts with provenance; CSV export; blocklist, retention, erasure; scoring and review; approval and send guard; reports and audit; backup and restore |
| Synthetic only | Built, tested against fakes, never verified against the real service | TED, RSS and website reading; AI providers; local agent runner with a real CLI; campaign mail, inbox, account mail; sender domain checks; outgoing webhooks |
| Planned | Not built | Everything in P03A to P03C; LinkedIn manual tasks; Claude Code, Codex and Grok adapters; MCP server |
| Postponed | Not scheduled | P08 managed cloud; community hub; marketplace; company data service |

Production limitations: [known limitations](docs/KNOWN-LIMITATIONS.md) and [release gates](docs/RELEASE-GATES.md). No independent security, legal or accessibility review has been done.

## Phases
The original phases and their results are kept. CR-006 adds P03A to P03C.

| Phase | Deliverable | Status |
|---|---|---|
| P00 | Specification and decisions | Complete |
| P01 | Monorepo, authentication, tenancy, database, queue, Compose, CI | Complete |
| P01B | Design system, themes, shell, rate limits | Complete |
| P02A | AI gateway and provider settings | Complete with fakes; no provider validated live |
| P02B | Local agent runner and CLI adapters | Partial: runner built; vendor adapters blocked on provider authorization |
| P03 | Knowledge, ICP, agents, signals, contact intake | Partial: built; acceptance needs a real permitted signal and a usability check |
| **P03A** | Target-based company discovery | Planned |
| **P03B** | Company research, enrichment and qualification | Planned |
| **P03C** | Contact discovery and verification | Planned, separate later milestone |
| P04 | Scoring, AI qualification, review, eligibility | Complete with fakes, for contacts |
| P05 | Campaigns, approval, send guard, suppression | Complete with a test mailbox |
| P06 | Inbox, replies, analytics, webhooks | Complete with a test mailbox |
| P07 | Self-host beta | Partial: open release gates |
| P08 | Managed cloud pilot | Postponed |

## Dependencies
```
P01 ─ P02A ─ P03 ─┬─ P04 ─ P05 ─ P06 ─ P07
                  └─ P03A ─ P03B ─┬─ discovery beta
                                  └─ P03C ─ person-level outreach
```
- P03A needs a company-level lead (M1): score, review and qualification exist only for contacts today.
- P03B needs one AI provider or local model verified live.
- P03C needs P03B, a privacy review (G9) and approved retention for people.
- Real email to prospects needs P03C or lawful imported contacts, and gates G2, G4, G6, G9 and G12.
- P02B vendor adapters and P08 block nothing here.
- P07 stays open in parallel. The discovery beta does not close it and is not a production release.

## Milestones, in order
| # | Milestone | Exit criteria |
|---|---|---|
| M0 | Approve scope; measure data coverage for one chosen region and industry | Owner approves this roadmap and, separately, the use of real public company data. Coverage and error rates recorded; primary provider confirmed or changed |
| M1 | Company-level leads | A company can be scored, reviewed, qualified and exported with no contact. Contact eligibility and send rules unchanged and their tests still pass |
| M2 | P03A: provider interface, first provider, discovery runs, screens | On fixtures: industry, area and ICP produce new companies with source and date; a stopped run resumes without duplicates; switch off means no outside request |
| M3 | P03A: identity resolution | Fixture set of duplicates and near-duplicates meets the agreed rates; weak matches wait for a person; an exclusion or blocklist entry removes a candidate |
| M4 | P03B: research and enrichment | Permitted pages read through the existing safe fetch with robots rules; every stored fact has URL, time and excerpt; budgets stop a run; personal details are not kept |
| M5 | P03B: AI qualification of companies | Every claim cites stored evidence or is marked inferred, missing or contradictory; one model verified live; works with AI off |
| M6 | Saved searches and schedules | A saved search reruns, reports only new or changed companies and respects daily limits |
| M7 | **Discovery beta acceptance** | The [acceptance run](docs/roadmap/ACCEPTANCE.md) passes and the owner signs it off |
| M8 | LinkedIn manual tasks | A person records a task, copies a prepared message, sends it themselves and records the outcome. No connection to LinkedIn |
| M9 | P03C: contact discovery and verification | Published business contacts with source and verification state; erasure, objection and retention tested; privacy review done |
| M10 | Real email outreach | The open release gates are closed; human approval unchanged |

M8 may move ahead of M7 without blocking it. P07 acceptance items (usability check, accessibility audit, real permitted signal) are best done with M7.

## Carried forward
Claude Code, Codex and Grok adapters; opt-in AI fallback; database-verified user context (CR-005); read-only MCP server; CRM connectors; assistant; lookalike search; automation builder.

## Not planned
Unauthorized scraping; automated LinkedIn connection requests or messages; automatic browsing of logged-in profiles; guessed contact addresses; sending without a person's approval; autonomous replies.

## Detail
[Traceability](docs/roadmap/TRACEABILITY.md) · [Discovery architecture](docs/roadmap/ARCHITECTURE.md) · [Providers](docs/roadmap/PROVIDERS.md) · [Screens and workflows](docs/roadmap/WORKFLOWS.md) · [Security and privacy](docs/roadmap/SECURITY-PRIVACY.md) · [Testing and acceptance](docs/roadmap/ACCEPTANCE.md)

## Change record
**CR-006** (proposed): target-based discovery is in scope; signal-based discovery is kept; LinkedIn is an approved later channel through manual tasks and prepared messages only; the discovery beta covers companies and published professional business contact details, with people in P03C; P08 stays postponed. It replaces the earlier exclusion of manual outreach tasks and the post-MVP placing of a LinkedIn channel; email stays the first channel.
