# Personal data: notes for operators

**Draft for legal review. Not legal advice and not a privacy notice you can publish as it stands.** You are the controller of what your installation holds; the project receives none of it.

## What is stored
| Data | About | Kept |
|---|---|---|
| Accounts: name, email, password hash, session address and browser | Your users | While the account exists; sessions 7 days |
| Contacts: name, work email, job title, company, country, language, source, basis, collection date | Prospects | 12 months from collection (configurable down) |
| Processing and permission records | Prospects | With the contact, then up to 36 months |
| Messages and replies | Prospects | With the contact |
| Blocklist: keyed hash of an address, the address itself unless erased | People who asked not to be contacted | While the workspace exists |
| Audit records; job and run records | Users, actions | 24 months; 90 days |
| AI task inputs and outputs | Whatever a task was given | 7 days by default, at most 30 |

## Where it goes
Nowhere by default. It leaves only when you configure it to: an AI provider or runner you enable (known names and addresses are removed from the text sent for qualification; another spelling can survive), a live source you turn on (queries only), an outgoing webhook (identifiers only).

## Requests from people
Access and portability: contact export. Correction: contact edit. Objection: blocklist. Erasure: contact erasure, which keeps only the keyed hash that stops a later intake. After a restore, erasures are applied again from the [ledger](BACKUP-RESTORE.md).

## Still open before real personal data
Jurisdiction review; a privacy notice for indirectly collected data, with its source and the date it was given (not recorded yet); the choice of Article 6(1) bases; a way to find a person by address across the workspace; applying a new blocklist entry to contacts already stored; approving the retention periods.
