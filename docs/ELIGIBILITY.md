# Sending eligibility, processing authorization and privacy
This is a product policy, not legal advice.

## Two separate questions
1. **Processing authorization:** may the workspace store and process this data? Recorded per contact with basis, source, collection date, recorder and retention date.
2. **Contact permission:** may this sender contact this recipient on this channel now? Recorded separately with jurisdiction, channel, basis, evidence, policy version, decider and expiry.

A lawful basis to process is never permission to contact. A score, a public address or a verified address is never permission.

## Eligibility decision
Deterministic code returns `eligible`, `ineligible` or `unknown`. **`unknown` and `ineligible` both deny sending.** Suppression overrides everything. Missing jurisdiction, missing policy, missing or expired evidence give `unknown`. AI output cannot create or change a record. Only Owner and Admin can record contact permission.

## Policy and evidence model
| Record | Minimum fields |
|---|---|
| eligibility_policy | workspace, jurisdiction, channel, version, permitted bases, required evidence, legal reviewer, review date |
| processing_record | contact, basis, source, collected at, recorded by, retention until |
| contact_permission | contact, channel, policy version, basis, evidence refs, decided by, decided at, expires at, withdrawn at |
| consent_evidence | what was agreed, text version, when, how, proof reference (where consent is required) |
| eligibility_decision | contact, message version, result, reasons, policy version, evaluated at |

## Records and decision
Records and the decision are for Owners and Admins, at the API and the database; Members are shown unknown, so the blocklist is not disclosed. The permission recorded last governs. It stops counting when withdrawn, expired, recorded under an earlier policy or another country's, or when the contact's address changes. The records follow the processing records' retention and are removed on erasure. No decision is stored until a message exists.

## Send guard
The guard runs in the worker, in the same transaction that records the attempt: exact approved version, activation, approving and activating members still Owner or Admin, mock sender checks, retention, lead review, allow-listed address, blocklist (address, `example.test`, company domain and parents), policy and permission, previous contact, daily ramp and campaign budget. Each attempt stores the result, reasons and policy version; this is the `eligibility_decision` record. A worker lost after claiming a job leaves the delivery unknown and it is never retried, also across pause and resume. Erasing a contact removes its drafts and keeps the attempt with its keyed hash, so daily limits and the opt-out link stay.

Draft checks are a fixed English phrase list for invented ties, other senders and injected instructions. They do not prove a sentence true and miss other wording and languages; a person approves every version. Sending window: Monday to Friday, 09:00 to 17:00 by default, by the clock of the time zone each workspace configures; an Owner or Admin may change days and hours. A workspace without a time zone sends nothing. The window is asked by the scheduler and again in the sending transaction, for campaign steps and replies alike; a campaign message it holds back waits, and a reply is refused. It is the workspace's clock, not the recipient's.

## Real commercial outreach
Disabled until a policy for the recipient's jurisdiction records a completed legal review (reviewer and date). Without it, sending is limited to explicitly allow-listed test recipients. No default policy ships as "reviewed".

In this version sending reaches allow-listed test recipients only, even with a reviewed policy.

## Opt-out by reply
A reply that asks to stop creates workspace suppression . A fixed phrase list per supported language decides the clear cases without a model; unclear cases keep sending paused until a person confirms. A model alone never lifts a suppression or creates permission.

Any reply, or a bounce, stops the remaining steps for that address in every campaign. The stop phrases are "unsubscribe", "stop emailing me", "remove me" and "do not (don't) contact me", read from the subject and the new text, not from quoted text; they block the address. Every other reply holds it until an Owner or Admin blocks or releases it. A permanent bounce marks the contact and pauses the campaign. The mailbox is read immediately before each send; if it cannot be read, nothing is sent and the campaign pauses. Mail is matched by thread headers, else by the sender's address; a forged message can therefore stop sending or block an address, never permit it.

## Privacy
- Privacy notice for people whose data was collected indirectly (for example GDPR Art. 14), with source disclosure; record when it was given.
- Access, correction, export, objection and erasure requests.
- Configurable retention per data class; expired data is deleted by a job. Retention periods must be reviewed before real personal data is stored.
- Erasure removes personal data but keeps a keyed hash (HMAC) of the address for suppression.

## Unsubscribe and sender domain
- Every commercial message carries `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058 one-click), a visible link, sender identity and postal address.
- The GET link shows a page and changes nothing (mail scanners follow links); POST unsubscribes, needs no login and is idempotent.
- Activation requires passing SPF, DKIM and DMARC alignment checks for the sender domain; a failed recheck pauses the campaign.
- Per-mailbox daily limits; bounce or complaint thresholds pause automatically.
