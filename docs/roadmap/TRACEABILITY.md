# Requirement and feature traceability

2026-12-31. IDs are those of the original specification, its accepted change requests (CR) and this revision (V, from CR-006). The original phase documents are kept unchanged in the project's development archive.

**State:** **I** implemented · **S** verified only with synthetic data or fakes · **P** planned · **B** blocked on a person or third party · **D** postponed. Test paths are under `tests/`; `int` is `integration`.

## Original requirements
| ID | Requirement | Phase | State | Evidence, or what is missing | Next |
|---|---|---|---|---|---|
| R01 | Authentication, roles, workspace isolation | P01 | I | `int/auth`, `int/roles`, `int/isolation` | |
| R02 | Website analysis, knowledge, ICP with accepted diffs | P03 | S | `int/knowledge`, `int/icps` | M0, M5 |
| R03 | AI gateway | P02A | S | `unit/provider-adapters`, `int/ai-execution` | M5 |
| R03 | Local runner with custom CLI | P02B | S | `int/runner`, `isolation/runner` | |
| R03 | Claude Code, Codex, Grok adapters | P02B | B | Provider authorization | Carried |
| R03 | Opt-in AI fallback | none | D | No fallback exists | Carried |
| R04 | CSV, companies, contacts, lists, dedupe, provenance, blocklists | P03, P04 | I | `int/csv`, `int/contacts`, `int/suppressions` | M3 |
| R05 | A real authorized signal source and a webhook | P03 | B | Webhook: `int/webhooks`. TED and RSS against fakes: `int/ted`, `int/rss` | M7 |
| R05a | Contacts only from permitted intake, never guessed | P03 | I | `int/contacts` | M9 |
| R06 | Score, AI qualification, preview, feedback | P04 | S | `unit/score`, `int/qualification`, `int/previews` | M1, M5 |
| R07 | Drafts, approval, sequences, eligibility, unsubscribe, sender checks | P05 | S | `int/outreach`, `int/eligibility`; sender checks are fixtures | M10 |
| R08 | Mailbox, replies, stop, inbox | P06 | S | `int/inbox`, `int/mail-parsing` | M10 |
| R09 | Reports, audit, REST/OpenAPI, signed webhooks | P06 | S | `int/reports`, `int/activity`; OpenAPI describes few bodies | |
| R10 | Compose install, backup, restore | P07 | I | `int/restore`, `int/upgrade`; amd64 only | P07 |
| R11 | Managed cloud | P08 | D | | |
| R12 | Design system, themes, WCAG 2.2 AA, phone | P01B | I | Automated checks: `e2e/2-ui`. No manual audit | M7 |

## CR-002
| ID | Requirement | State | Evidence, or what is missing |
|---|---|---|---|
| N01 | Evidence-marked AI claims | S | `unit/ai-tasks` |
| N02 | No personalization on missing or contradictory facts | S | `int/outreach`, fixed English phrases |
| N03 | No invented sender ties | S | `int/outreach`, fixed English phrases |
| N04 | Accuracy evaluation | S | `unit/ai-claim-fixtures` |
| N05 | Per-source exclusions | I | `int/sources`, `unit/exclusions` |
| N06 | Exclusion reasons shown | I | `unit/exclusions` |
| N07 | ICP fixtures | S | `unit/icp-fixtures` |
| N08 | Immutable first origin | I | `int/signals`, `int/contacts` |
| N09 | Last success and next run | I | `int/agents` |
| N10 | Source health, stalled runs | I | `int/agents` |
| N11 | Country and language | I | `int/contacts` |
| N12 | Draft language | S | English only |
| N13 | Footer language | S | English only |
| N14 | Coverage diagnostics | I | `int/sources` |
| N15 | A new user completes a draft agent without documents | B | Needs a new tester (M7) |
| N16 | Recipient allow-list | I | `int/outreach` |
| N17 | Spacing and ramp | S | `int/outreach` |
| N18 | Opt-out by reply | S | `int/inbox` |
| N19 | Reply labels | S | `int/inbox` |
| N20 | Usage labels | S | `unit/ai-usage` |
| N21 | Request identifier | S | `int/ai-execution` |
| N22 | Local-only AI | S | `int/ai-execution` |
| N23 | Enrichment budget | S | `int/enrichment` |
| N24 | Renewal and trial reminders, invoices | D | P08 |
| N25 | Cancellation shows its effective date and confirms; export until then | D | P08 |
| N26 | Pausing an agent is visibly not cancelling | D | P08 |
| N27 | Documented retry, outstanding-invoice and refund rules | D | P08 |
| N28 | Redacted diagnostics | I | `unit/diagnostics` |
| N29 | Human escalation for hosted incidents | D | P08 |

## CR-003, CR-004, CR-005 and later backlog
| Item | State | Note | Next |
|---|---|---|---|
| CR-003 business signal feed | S | `int/signal-feed`; no live data | M7 |
| CR-003 activity feed, export, reports | I | `int/activity` | |
| CR-003 community hub and marketplace | D | Owner decision | |
| CR-004 on-demand discovery against the ICP, permitted sources | P | Extended by CR-006 | M2 to M5 |
| CR-004 registries, search, job boards | P | Registries and optional search in P03A | M2, M3 |
| CR-004 retention periods | I | `int/retention`; approval for real data pending | M0 |
| CR-004 central company database | D | | |
| CR-005 database-verified user context | P | Experiment only | Carried |
| Read-only MCP server | P | First post-MVP feature | Carried |
| CRM connectors, assistant, lookalikes, automation builder | D | | |
| Manual outreach tasks | P | Approved for LinkedIn by CR-006 | M8 |

## CR-006
| ID | Requirement or feature | Phase | State | Already there | Milestone |
|---|---|---|---|---|---|
| V01 | Signal-based discovery, preserved | P03 | S | Feed, agents | M7 |
| V02 | Target-based autonomous company discovery | P03A | P | Agents, runs | M2 |
| V03 | Industry, location, ICP as input | P03A | P | ICP with countries and industries | M2 |
| V04 | Business research and enrichment | P03B | P | Website enrichment, off (`int/enrichment`) | M4 |
| V05 | Evidence-backed AI qualification of companies | P03B | P | Contact qualification (S) | M1, M5 |
| V06 | Lead scoring and management for companies | P04 ext. | P | Contact scoring and review (S) | M1 |
| V07 | Personalized outreach preparation | P05 | S | Email drafts | M8, M10 |
| V08 | Human-approved email outreach | P05, P06 | S | Test mailbox | M10 |
| V09 | Human-controlled LinkedIn tasks | new | P | None | M8 |
| V10 | Saved searches and scheduled discovery | P03A | P | Scheduled agents (I) | M6 |
| V11 | Exportable lead data | P04 ext. | P | Contact CSV (I); no company lead export | M1 |
| V12 | Pluggable AI models | P02A | S | Gateway | M5 |
| V13 | Pluggable discovery providers | P03A | P | Source adapters for signals only | M2 |
| V14 | User-controlled infrastructure, data and cost | P01, P02A | I | Self-host, limits; discovery budgets planned | M4 |
| V15 | Published professional business contact details | P03B | P | None | M4 |
| V16 | Personal contact discovery and verification | P03C | P | None | M9 |
| V17 | End-to-end acceptance with unknown businesses | P03A, P03B | P | | M7 |

## Phases and gates
| Item | State | Open |
|---|---|---|
| P00, P01, P01B | I | |
| P02A | S | Live provider validation |
| P02B | B | Vendor adapters |
| P03 | B | Real permitted signal, N15 |
| P04, P05, P06 | S | Real services |
| P07 | B | Gates G2, G3, G4, G6, G9, G12, sign-off, audits |
| P08 | D | |

[Release gates](../RELEASE-GATES.md) hold the state of G1 to G15.
