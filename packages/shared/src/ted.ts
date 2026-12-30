/**
 * PG-08: the TED Search API request and the mapping of its notices to signals. Pure; nothing here sends a request.
 *
 * Field names and shapes follow TED's published OpenAPI description (https://api.ted.europa.eu/api-v3.yaml, read
 * 2026-12-26): `publication-number` and `publication-date` are strings, `notice-title` maps a three-letter
 * language code to a string, `buyer-country` is a list of strings. The description states no date or country code
 * format, so both are read strictly and are unknown otherwise.
 *
 * Only these fields are requested. Descriptions are free text that can name people, and contacts and tenderers
 * are personal data: none of them is asked for.
 */
import { z } from 'zod';
import { type NormalizedSignal, normalizeSignal } from './signals.js';

export const TED_SEARCH_URL = 'https://api.ted.europa.eu/v3/notices/search';
export const TED_FIELDS = ['publication-number', 'notice-title', 'publication-date', 'buyer-country'] as const;
/** Below the documented 250, so that a page of titles in every language stays within the fetch size limit. */
export const TED_PAGE_SIZE = 100;
/** The documented 15,000 notices reachable by page number. */
export const TED_MAX_PAGE = 150;

export const tedSearchBody = (query: string, page: number) => JSON.stringify({ query, fields: TED_FIELDS, page, limit: TED_PAGE_SIZE });

const response = z.object({
  notices: z.array(z.unknown()).max(TED_PAGE_SIZE),
  totalNoticeCount: z.number().int().nonnegative().optional(),
  timedOut: z.boolean().optional(),
});

/** `null` if the body is not a search response. */
export function readTedResponse(body: string): { notices: unknown[]; total: number | null; timedOut: boolean } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const result = response.safeParse(parsed);
  if (!result.success) return null;
  return { notices: result.data.notices, total: result.data.totalNoticeCount ?? null, timedOut: result.data.timedOut ?? false };
}

const tedNotice = z.object({
  /** As TED numbers a notice, for example `1-2024`. Identifies it within TED. */
  'publication-number': z.string().regex(/^\d{1,8}-\d{4}$/),
  'notice-title': z.record(z.string(), z.unknown()),
  'publication-date': z.string().optional().catch(undefined),
  'buyer-country': z.array(z.string()).optional().catch(undefined),
});

/** ISO 3166-1 codes of the EU, EEA, Switzerland and the United Kingdom. Any other three-letter code is unknown. */
const COUNTRIES = new Map(
  'AUT:AT BEL:BE BGR:BG HRV:HR CYP:CY CZE:CZ DNK:DK EST:EE FIN:FI FRA:FR DEU:DE GRC:GR HUN:HU IRL:IE ITA:IT LVA:LV LTU:LT LUX:LU MLT:MT NLD:NL POL:PL PRT:PT ROU:RO SVK:SK SVN:SI ESP:ES SWE:SE ISL:IS LIE:LI NOR:NO CHE:CH GBR:GB'
    .split(' ')
    .map((pair) => pair.split(':') as [string, string]),
);
/** ISO 639-2 codes of the EU's official languages. */
const LANGUAGES = new Map(
  'bul:bg hrv:hr ces:cs dan:da nld:nl eng:en est:et fin:fi fra:fr deu:de ell:el hun:hu gle:ga ita:it lav:lv lit:lt mlt:mt pol:pl por:pt ron:ro slk:sk slv:sl spa:es swe:sv'
    .split(' ')
    .map((pair) => pair.split(':') as [string, string]),
);

/** The English title, else the first by language code, a known language before an unknown one. */
function titleOf(titles: Record<string, unknown>): { title: string; language: string | undefined } | null {
  const given = Object.entries(titles).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '');
  given.sort(([a], [b]) => Number(b === 'eng') - Number(a === 'eng') || Number(LANGUAGES.has(b)) - Number(LANGUAGES.has(a)) || a.localeCompare(b));
  const [first] = given;
  return first ? { title: first[1], language: LANGUAGES.get(first[0]) } : null;
}

/** `null` if the notice has no usable number or title. */
export function mapTedNotice(input: unknown, sourceId: string): NormalizedSignal | null {
  const notice = tedNotice.safeParse(input);
  if (!notice.success) return null;
  // Bulk files pad the number with zeros; the notice address does not.
  const number = notice.data['publication-number'].replace(/^0+/, '');
  const chosen = titleOf(notice.data['notice-title']);
  if (number.startsWith('-') || !chosen) return null;
  // Buyers in several countries leave no one country to state.
  const countries = new Set(notice.data['buyer-country']);
  const [country = ''] = countries.size === 1 ? countries : [];
  return normalizeSignal({
    sourceId,
    externalId: number,
    type: 'public_tender',
    title: chosen.title,
    url: `https://ted.europa.eu/en/notice/${number}/html`,
    eventDate: /^(\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})?$/.exec(notice.data['publication-date'] ?? '')?.[1],
    country: COUNTRIES.get(country),
    language: chosen.language,
  });
}
