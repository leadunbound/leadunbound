# Proposed screens and workflows

Proposal under CR-006, extending the existing modules (Overview, Agents, Discover, Leads, Review queue, Inbox, Reports, Company knowledge, Settings). Target-based search is a kind of agent, so lifecycle, runs and schedules work as they do today.

## Find companies
1. **Discover → New search.** Industry, area (country, region, city or radius), ICP (existing or new), keywords and exclusions.
2. **Check the mapping.** The categories that will be searched, shown before anything runs; the person edits them.
3. **Sources and limits.** Providers with licence and cost, maximum companies, whether to read websites, which model, spending and daily limits.
4. **Estimate and start.** Matching record count from local data; the outside requests and AI calls it would make. Start is explicit.
5. **Watch.** Found, duplicate, excluded, researched, qualified, failed; pause, resume, cancel.

## Review
- **List:** company, place, category, fit, score, evidence count, source, found date. Filters; new since last run.
- **Company:** facts with their source and excerpt, qualification claims linked to evidence, what is missing or contradictory, possible duplicates.
- **Decide:** approve, reject with a reason, exclude from future searches, merge or keep apart.

## Export
Chosen or filtered companies as CSV: company, published business contacts, fit, score, reasons, evidence links, source attribution. Formula-safe, as contact export is now.

## Save and schedule
Save the search, choose an interval, and see only new or changed companies on each run.

## LinkedIn tasks (M8)
On an approved company: **New LinkedIn task** → the person enters a profile address → AI prepares a message from cited facts → the person edits and copies it, sends it on LinkedIn themselves, then records sent, replied or declined. LeadUnbound opens no LinkedIn session and reads no LinkedIn page. An objection recorded here blocks every channel.

## Settings
Providers and their switches; imported datasets with release and age; limits; attribution notices.

## Always
Roles as today: Owner and Admin enable providers and spending; Members search, review and export within them. Empty, partial and failed states say what happened and what to do. Keyboard use, both themes and phone widths for review.
