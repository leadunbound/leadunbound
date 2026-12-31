# Discovery: testing and acceptance

Under CR-006. Thresholds are the owner's (2026-12-31) unless marked *proposed*.

## Automated, with fixtures and fake servers
| Level | Covers |
|---|---|
| Unit | Category mapping, normalization, identity rules, extraction, personal-detail filter, limits |
| Contract | One suite every provider adapter passes: paging, errors, rate limits, attribution, storage rights |
| Integration | Runs, resume after a killed worker, idempotency, isolation, roles, switches off, budgets, suppression, retention, erasure |
| Hostile input | Injected instructions, oversize and malformed pages and files, redirects to private addresses, CSV formulas |
| Browser | New search to export, both themes, phone width, automated accessibility checks |
| Accuracy | Labelled synthetic set for duplicates, fit and claim support, with recorded rates |

CI makes no outside request and uses no real company or person. Existing tests stay, and none is weakened to pass.

## Definitions
| Term | Meaning |
|---|---|
| Relevance | Share of a checked sample that is a real business in the requested industry **and** location. It is precision, not coverage |
| Coverage | Which parts of the area have results, and how many. Recall is reported only against a named, appropriate reference dataset, never otherwise |
| Duplicate rate | Share of results that are the same business as another result |
| Website availability | Share with a website, and share of those that respond and belong to the business |
| Stale | Closed, moved or renamed when checked |

## Coverage benchmark (M1)
Cyprus; hotels, resorts and other accommodation. Company-level public information only, from sources whose terms were read and dated. No restricted platforms, no outreach, no paid credits. The collected records are kept locally and not published; the report gives totals, method and dataset release, so another person can reproduce it.

Report per candidate provider: unique businesses; relevance; duplicate rate; website availability; missing fields; stale records; spread by district; original source of every record; licence, attribution and redistribution terms; cost.

**Sample:** 100 records per provider (all if fewer), drawn at random with a recorded seed, checked against the business's own site or an authoritative register. Each judgement records the evidence used. Unverifiable records count as not relevant and are also reported apart. State the confidence interval (*proposed*: 95%, Wilson).

## Prototype acceptance (M4)
| Criterion | Threshold |
|---|---|
| Unique real businesses discovered with no manual import | At least 50 |
| Relevance on the sample | At least 70% |
| Results with their original source recorded | 100% |
| Duplicate rate, website availability, missing fields, stale records, geographic coverage | Measured and reported |
| Representative sample checked against authoritative or company-controlled sources | Done |

## Beta acceptance run (M7)
A real run on the operator's own installation, not in CI, by a person who did not build the feature: fresh install, import the dataset, enable a verified model, state industry, location and ICP, then review and export. No company is imported or typed by hand.

| Criterion | Threshold |
|---|---|
| Unique new businesses | At least 50 |
| Relevance, sampled as above | At least 85% |
| Website belongs to the business | At least 85% (*proposed*) |
| Duplicate rate | At most 3% (*proposed*) |
| AI claims citing stored evidence | 100% cite; at least 90% supported on a sample (*proposed*) |
| Facts and channels without source and date | None |
| Named people or personal addresses stored | None |
| Requests to sources that are not enabled | None |
| Run survives a worker restart without repeats | Yes |
| Export opens with attribution | Yes |

Record dataset release, model, duration, request and token counts and cost. A failed threshold is reported as failed, with the figures. No message is sent to anyone.
