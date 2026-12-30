/** Pure functions for CR-003 A: normalization and duplicate detection. All input is untrusted text. */

export const SIGNAL_TYPES = ['hiring', 'expansion', 'funding', 'new_company', 'product_announcement', 'public_tender', 'buying_intent', 'technology_adoption'] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

/** A report of an event as a source gave it. */
export interface SignalReport {
  sourceId: string;
  externalId?: string;
  type?: string;
  title: string;
  url: string;
  excerpt?: string;
  eventDate?: string;
  country?: string;
  language?: string;
}

/** `null` means unknown. */
export interface NormalizedSignal {
  sourceId: string;
  externalId: string | null;
  type: SignalType | null;
  title: string;
  url: string;
  excerpt: string | null;
  eventDate: string | null;
  country: string | null;
  language: string | null;
}

const MAX_TITLE = 300;
const MAX_EXCERPT = 2000;
const MAX_URL = 2048;
const MAX_ID = 200;
const TRACKING = /^(utm_[a-z_]+|fbclid|gclid|mc_cid|mc_eid)$/i;

/** Composed Unicode, no control characters, single spaces, at most `max` characters; `null` if nothing is left. */
function clean(value: string | undefined, max: number): string | null {
  if (value === undefined) return null;
  const text = value
    .slice(0, max * 4)
    .replace(/\p{Surrogate}/gu, '\ufffd')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim();
  return [...text].slice(0, max).join('').trim() || null;
}

/** One spelling of an http(s) address. Only what cannot name another page is removed. */
export function canonicalUrl(value: string): string | null {
  if (value.length > MAX_URL || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  url.searchParams.sort();
  return url.href.length > MAX_URL ? null : url.href;
}

/** A date or a date with time and offset. A day that does not exist is unknown, not the next one. */
function isoDate(value: string | undefined): string | null {
  const parts = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(value ?? '');
  if (!parts) return null;
  const day = new Date(`${parts[1]}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== parts[1]) return null;
  const moment = new Date(value!);
  return Number.isNaN(moment.getTime()) ? null : moment.toISOString();
}

/** `null` if there is no usable title or address. Nothing is derived that the source did not say. */
export function normalizeSignal(report: SignalReport): NormalizedSignal | null {
  const title = clean(report.title, MAX_TITLE);
  const url = canonicalUrl(report.url);
  if (!title || !url) return null;
  return {
    sourceId: report.sourceId,
    externalId: clean(report.externalId, MAX_ID),
    type: SIGNAL_TYPES.find((type) => type === report.type) ?? null,
    title,
    url,
    excerpt: clean(report.excerpt, MAX_EXCERPT),
    eventDate: isoDate(report.eventDate),
    country: /^[A-Z]{2}$/.test(report.country ?? '') ? report.country! : null,
    language: /^[a-z]{2,3}$/.test(report.language ?? '') ? report.language! : null,
  };
}

/** For comparison only: case, quote and dash styles and closing punctuation do not matter. Accents and numbers do. */
const comparable = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟«»]/g, '"')
    .replace(/\p{Pd}/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.!?。 ]+$/u, '')
    .trim();

export type Match = 'source_id' | 'url' | 'text';

export const titleKey = (title: string) => comparable(title);

/** Title and excerpt as compared. Without an excerpt it identifies the title only, which alone is not a match. */
export const contentKey = (title: string, excerpt: string | null) => JSON.stringify([comparable(title), excerpt === null ? null : comparable(excerpt)]);

interface Stated {
  eventDate: string | null;
  country: string | null;
}

/** Reports that state another country or day are about another event. */
export const contradicts = (a: Stated, b: Stated) =>
  (a.country !== null && b.country !== null && a.country !== b.country) ||
  (a.eventDate !== null && b.eventDate !== null && a.eventDate.slice(0, 10) !== b.eventDate.slice(0, 10));

/** A source that numbers its items says that two numbers are two items. */
const numberedApart = (a: NormalizedSignal, b: NormalizedSignal) =>
  a.sourceId === b.sourceId && a.externalId !== null && b.externalId !== null && a.externalId !== b.externalId;

/**
 * How two reports are known to describe one event, or `null`. A source's own id is decisive, within that source.
 * An address is not: many items may share a listing page, so the title must match and no text may differ.
 */
export function sameEvent(a: NormalizedSignal, b: NormalizedSignal): Match | null {
  if (a.sourceId === b.sourceId && a.externalId !== null && a.externalId === b.externalId) return 'source_id';
  if (numberedApart(a, b) || contradicts(a, b)) return null;
  const bothExcerpts = a.excerpt !== null && b.excerpt !== null;
  const sameContent = contentKey(a.title, a.excerpt) === contentKey(b.title, b.excerpt);
  if (a.url === b.url && titleKey(a.title) === titleKey(b.title) && (!bothExcerpts || sameContent)) return 'url';
  return bothExcerpts && sameContent ? 'text' : null;
}

export interface SignalGroup {
  /** The first report, unchanged. */
  signal: NormalizedSignal;
  /** Every distinct report, the first included. */
  sources: NormalizedSignal[];
}

interface Building {
  order: number;
  members: { order: number; report: NormalizedSignal }[];
}

/** Where to look for candidates; `sameEvent` decides. */
const lookups = (signal: NormalizedSignal) => [
  ...(signal.externalId ? [JSON.stringify(['id', signal.sourceId, signal.externalId])] : []),
  JSON.stringify(['url', signal.url, titleKey(signal.title)]),
  ...(signal.excerpt ? [JSON.stringify(['text', contentKey(signal.title, signal.excerpt)])] : []),
];

/** Nothing stated in one group may contradict the other: no report can bridge two events. */
const compatible = (a: Building, b: Building) =>
  a.members.every(({ report }) =>
    b.members.every(({ report: other }) => !contradicts(report, other) && !numberedApart(report, other) &&
      !(report.url === other.url && report.excerpt !== null && other.excerpt !== null && contentKey(report.title, report.excerpt) !== contentKey(other.title, other.excerpt))),
  );

/** One record for each event, keeping every source. */
export function groupSignals(reports: readonly NormalizedSignal[]): SignalGroup[] {
  const index = new Map<string, Set<Building>>();
  const groups = new Set<Building>();
  const seen = new Set<string>();
  const add = (key: string, group: Building) => index.set(key, (index.get(key) ?? new Set()).add(group));
  reports.forEach((report, order) => {
    const identity = JSON.stringify(report);
    if (seen.has(identity)) return;
    seen.add(identity);
    const own: Building = { order, members: [{ order, report }] };
    let target = own;
    const candidates = new Set(lookups(report).flatMap((key) => [...(index.get(key) ?? [])]));
    for (const other of [...candidates].sort((a, b) => a.order - b.order)) {
      if (!groups.has(other) || other === target) continue;
      const match = other.members.map((member) => sameEvent(member.report, report)).find((found) => found !== null);
      // A source's own id places a report with its item whatever else it says.
      if (!match || (match !== 'source_id' && !compatible(other, target))) continue;
      const [keep, drop] = other.order < target.order ? [other, target] : [target, other];
      keep.members.push(...drop.members);
      groups.delete(drop);
      for (const { report: moved } of drop.members) for (const key of lookups(moved)) add(key, keep);
      target = keep;
    }
    groups.add(target);
    for (const key of lookups(report)) add(key, target);
  });
  return [...groups]
    .sort((a, b) => a.order - b.order)
    .map((group) => {
      const sources = group.members.sort((a, b) => a.order - b.order).map((member) => member.report);
      return { signal: sources[0]!, sources };
    });
}
