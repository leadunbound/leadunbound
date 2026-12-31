# Autonomous discovery: proposed architecture

Proposal under CR-006. Nothing here is built. It extends the existing [architecture](../ARCHITECTURE.md): same API, worker, queue, database isolation and AI gateway.

## Flow
```
search (industry, area, ICP, limits)        signals (existing)
        │                                        │
        ▼                                        ▼
  discovery provider ──► candidate ──► identity resolution ──► company
                                                                 │
                     research (permitted pages) ◄────────────────┤
                              │                                  │
                              ▼                                  ▼
                     evidence and facts ──► qualification ──► score ──► review ──► export
```

## Parts
| Part | Where | Notes |
|---|---|---|
| `DiscoveryProvider` interface | `packages/shared`, adapters in `apps/worker` | Declares capabilities (area, category, keyword), cost per call, licence, attribution and what may be stored. A provider that does not permit storage cannot be registered |
| Category mapping | `packages/shared` | ICP industry words to provider categories. AI may suggest; a person confirms |
| Provider data | database | A bulk extract is imported by an operator command into shared reference tables, read-only to the application. No search terms leave the server |
| Discovery run | API, worker, queue | Built on agents, agent runs and the job outbox |
| Identity resolution | worker | Registry identifier or LEI, then registrable domain, then normalized name with address. Weak matches wait for a person. Shared hosting and directory domains never merge |
| Research | worker | Existing safe fetch and robots handling; a few pages per site (home, about, contact, imprint), no link following beyond them |
| Extraction | worker | Structured data (schema.org, meta) first; AI only for what remains |
| Qualification | API, AI gateway | New task type for companies, schema-validated, claims cite evidence identifiers |

## Data
| New | Holds |
|---|---|
| Search definition | Area, categories, keywords, ICP version, providers, limits, schedule |
| Discovery run and step | State, counts, cost, errors, resume cursor |
| Candidate | Provider record, identifiers, match decision, link to company |
| Evidence | URL, provider, retrieval time, excerpt, content hash |
| Company channel | Published business phone, role address, contact page, profile link entered or published |
| Company review and qualification | Beside the contact ones, which stay unchanged so send rules cannot be weakened |

Existing `Company`, `CompanyFact` and `CompanySource` are reused; the first origin stays immutable. ICP criteria gain areas smaller than a country (region, city, radius) and keywords, as a new criteria version so earlier results keep theirs.

## Jobs
- A run is a chain of small jobs: search, resolve, research, qualify. Each has an idempotency key, so a restart or retry repeats nothing that is paid for or already stored.
- Pause, cancel and time limits apply between jobs. A partial run keeps its results and says what is missing.
- Per workspace and per provider: request rate, daily requests, AI tokens and a spending ceiling where the provider reports cost. Reaching a limit stops the run and says so.
- A provider failure marks that provider's part failed; it never switches provider or model silently.

## Switches
Discovery, research, each online provider and each AI destination are off until the operator enables them, checked both where a job is accepted and where it runs. With them off, the product works on imported data and makes no outside request.

## Choices for the owner
| Choice | Proposal |
|---|---|
| Primary data source | Local extract of an openly licensed places dataset, confirmed by M0 |
| Reference tables shared by workspaces | Yes: public data only, no workspace writes, searches stay per workspace |
| Company before contact as the unit of a lead | Yes |
| New dependency for reading bulk files | Decide in M0 after comparing options |
