# Discovery: testing and acceptance

Proposal under CR-006. Thresholds marked *proposed* need the owner's decision; M0 measurements may change them.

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

## The acceptance run (M7)
The beta is accepted only by a real end-to-end run. It needs the owner's approval for real public company data and runs on the operator's own installation, not in CI.

1. Fresh installation. Import the dataset extract and enable a verified model. No company is imported or typed in by hand.
2. A person who did not build the feature states an industry, a location and an ICP.
3. LeadUnbound finds companies, resolves duplicates, reads permitted pages, qualifies and scores them.
4. The person reviews and exports.

| Criterion | Threshold |
|---|---|
| Companies new to the workspace | At least 50 (*proposed*) |
| In the requested industry and location, checked by hand on a sample of 50 | At least 70% (*proposed*) |
| Website belongs to the company, same sample | At least 85% (*proposed*) |
| Duplicates in the export | At most 3% (*proposed*) |
| AI claims citing stored evidence that supports them, on a sample | 100% cite; at least 90% supported (*proposed*) |
| Facts and channels without source and date | None |
| Named people or personal addresses stored | None |
| Requests to sources that are not enabled | None |
| Run survives a worker restart without repeats | Yes |
| Export opens with attribution | Yes |

Record the dataset release, model, duration, request and token counts and cost. Keep the sample judgements privately; publish only totals. A failed threshold is reported as failed, with the figures. No message is sent to anyone.
