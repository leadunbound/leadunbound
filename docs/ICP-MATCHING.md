# ICP matching rules
Whether recorded facts fit an ideal customer profile. Implemented in `packages/shared/src/icp-match.ts`: deterministic, with reasons, no score, and no permission to contact anyone.
Every stated criterion is a required one:

1. Each stated criterion is `match`, `no_match` or `unknown` (the signal or company has no value for it).
2. An exclusion applies to its own field. One that applies gives `no_match`.
3. Otherwise any criterion that is `no_match` gives `no_match`.
4. Otherwise, if every stated criterion is `match`, the result is `match`.
5. Otherwise the result is `unknown`. An ICP with no criteria is `unknown`.

Company size is compared as headcounts: `120`, `50-200`, `500+`, `<10`. A recorded range inside the stated ranges meets them, one that touches none does not, and a partial overlap or any other wording that is not identical is `unknown`.

In the feed, the selected ICP applies. With none selected: `match` if any active ICP matches, `no_match` if all say `no_match`, else `unknown`.

## What matching can use
Signals and companies store country and language; an ICP's countries are compared with a linked company's, never the event's. Signals do not carry industry, company type or size, and roles belong to contacts. So an ICP naming those gives `unknown` at best for signals, unless it fails on geography or an exclusion.
