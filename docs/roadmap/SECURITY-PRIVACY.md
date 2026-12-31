# Discovery: security and privacy requirements

Requirements for P03A to P03C. They add to the [security design](../SECURITY.md), [privacy notes](../PRIVACY.md) and [eligibility rules](../ELIGIBILITY.md), and weaken none of them. Not legal advice.

## Security
| ID | Requirement |
|---|---|
| DS1 | Every outside request goes through the safe fetch or the AI transport; private and local addresses stay refused |
| DS2 | Off by default, checked where a job is accepted and where it runs; a test shows no request when off |
| DS3 | Fetched pages and provider records are untrusted: size limits, safe parsing, no script execution, no tools for the model, output validated against a schema |
| DS4 | Text from outside cannot change criteria, limits, providers or approvals |
| DS5 | Workspace isolation on every new table, with tests; reference data is read-only to the application |
| DS6 | Provider keys stored as AI keys are now; never logged or sent to the browser |
| DS7 | Limits on requests, time, size, tokens and spending, enforced server side |
| DS8 | Imported dataset files are checked for release and integrity before use |
| DS9 | Exports are formula-safe and audited |

## Privacy
| ID | Requirement |
|---|---|
| DP1 | P03A and P03B keep company data. Named people, personal addresses and personal phone numbers are not extracted or stored; if it is unclear whether a detail is personal, it is dropped |
| DP2 | A generic business address can still be personal data, for example for a sole trader. Such records can be erased, objected to and excluded like contacts |
| DP3 | No address is guessed or built from a pattern |
| DP4 | Every fact and channel keeps its source and collection date; attribution goes with exports |
| DP5 | Retention periods for companies, evidence and candidates are set and enforced by a job before real data is collected |
| DP6 | A suppression or exclusion survives later runs and re-imports |
| DP7 | Text sent to a hosted model is minimal and, when the workspace is local-only, is not sent |
| DP8 | robots.txt and site terms are respected; no logged-in pages; no LinkedIn or social profile reading |
| DP9 | Finding or publishing an address is not permission to contact it; unknown still denies sending |

## Before real data
The owner approves it for a named region and purpose. A person reads and dates each source's terms. Collecting real business data, even published, may involve personal data, so the jurisdiction and privacy review (gate G9) is done for that scope. P03C additionally needs a lawful basis, a notice for indirectly collected data with its source and date, and access, correction, objection and erasure by person.

## Open security work
Open items from internal reviews are tracked privately and are release gates for network-exposed use; an independent security review has not been done.
