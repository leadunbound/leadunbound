# Discovery provider comparison

Read on 2026-12-31. Terms and prices change, and this is not legal advice: a person reads and dates the primary terms before an adapter is enabled. **Checked** means the provider's own page was read; **unverified** means it was not.

## Company sources
| Source | Gives | Licence and storage | Cost | Limits | Self-hosted | Basis |
|---|---|---|---|---|---|---|
| [Overture Maps Places](https://docs.overturemaps.org/guides/places/) | Names, addresses, websites, phones, emails, social links, categories | CDLA Permissive 2.0, Apache 2.0, CC0 by source; [attribution](https://docs.overturemaps.org/attribution/) per source; monthly | Data free; operator's disk and bandwidth | Coverage and accuracy unknown until measured | Yes, bulk files | Checked |
| [Foursquare OS Places](https://opensource.foursquare.com/places-notice-txt/) | Places with websites and categories | Apache 2.0, notice must be kept | Data free | [Access needs an account and token](https://docs.foursquare.com/data-products/docs/access-fsq-os-places) | Yes, after download | Checked |
| OpenStreetMap extract | Businesses as mapped, some contact tags | ODbL: share-alike can apply when a derived database is used publicly ([FAQ](https://osmfoundation.org/wiki/Licence/Licence_and_Legal_FAQ)) | Free | Uneven business coverage | Yes, extract or own Overpass | Unverified |
| [Public Overpass](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html) | Same, by query | ODbL | Free | About 10,000 requests and 1 GB a day; not meant as an application backend | Public instance unsuitable | Checked |
| [Public Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | Geocoding only | ODbL | Free | 1 request a second; systematic queries forbidden | Self-host for any volume | Checked |
| [Google Places](https://developers.google.com/maps/documentation/places/web-service/policies) | Rich business data | Names and addresses may not be saved; place ID may | Paid per request | | No | Policy checked; prices unverified |
| CSV import | Whatever the operator holds | The operator's rights | Free | | Yes | Built |

## Finding and reading websites
| Source | Use | Restrictions | Cost | Basis |
|---|---|---|---|---|
| The company's own site | Facts and published business contacts | robots.txt and site terms | Bandwidth and AI | Built for enrichment, off |
| [SearXNG](https://github.com/searxng/searxng) | Find a missing website | AGPL-3.0; queries go on to upstream engines, whose terms apply and which may block | Free, self-hosted | Licence checked; upstream terms unverified |
| [Brave Search API](https://api-dashboard.search.brave.com/terms-of-service) | Same | Results may not be stored or built into a database | About $5 per 1,000 requests; the pricing page is inconsistent about the free credit | Terms checked; price unverified |
| [Common Crawl](https://commoncrawl.org/terms-of-use) | Bulk pages | Limited licence; bars harvesting personal information | Processing only | Checked |

## Identity and registries
| Source | Gives | Terms and limits | Basis |
|---|---|---|---|
| [GLEIF](https://www.gleif.org/en/meta/lei-data-terms-of-use) | Legal entity identity | CC0; only entities with an LEI | Checked |
| [Companies House](https://developer-specs.company-information.service.gov.uk/guides/rateLimiting) | UK register | Free key; 600 requests in 5 minutes | Limit checked |
| OpenCorporates | Many registers | Paid, share-alike style terms | Unverified |
| National registers elsewhere (for example GEMI) | Legal entities | Per register | Unverified |

## Signal sources (kept)
TED public tenders and publisher RSS feeds have adapters, off, and need a dated terms and privacy review. A signed webhook takes first-party events.

## Recommendation
A candidate order for the M1 benchmark, not an architectural commitment.

1. **Primary:** Overture Places as a local extract: permissive, storable, no per-query cost, no search leaves the server. M1 compares it with an OpenStreetMap extract and, if access is approved, Foursquare OS Places.
2. **Optional:** an OpenStreetMap extract, kept in separate tables so its share-alike terms do not spread.
3. **Website finding, optional:** self-hosted SearXNG, off by default, only for companies without a website.
4. **Identity:** GLEIF and Companies House where they apply.
5. **Excluded as stored sources:** Google Places and Brave Search results, under the terms above. Common Crawl for this purpose.
6. **Later, bring your own key:** commercial data whose licence permits storage.
