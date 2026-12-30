/**
 * PG-16: RSS 2.0, RSS 1.0 and Atom to signals. Pure; nothing here sends a request. The document is untrusted and
 * already parsed without a DOCTYPE.
 *
 * Only the title, link, id, date, language and a short excerpt are read. Authors and contributors are never read,
 * and neither is an entry's full text (`content`, `content:encoded`): CR-004 allows an excerpt and the link.
 */
import { pageText } from './page-text.js';
import { type NormalizedSignal, normalizeSignal } from './signals.js';

/** An element as `parseXml` gives it. */
export interface FeedElement {
  name: string;
  attributes: ReadonlyMap<string, string>;
  children: FeedElement[];
  text: string;
}

export const FEED_MAX_ITEMS = 100;
export const FEED_MAX_EXCERPT = 500;
/** `normalizeSignal` would cut a longer id, and two cut ids could be equal. */
const MAX_ID = 200;

const child = (of: FeedElement, name: string) => of.children.find((element) => element.name === name);
const textOf = (of: FeedElement, name: string) => child(of, name)?.text.trim() || undefined;

/** Markup to plain text, cut to an excerpt. */
const excerptOf = (text: string | undefined, html: boolean) =>
  text === undefined ? undefined : [...pageText(text, html ? 'text/html' : 'text/plain')].slice(0, FEED_MAX_EXCERPT).join('');

/** A link as written, resolved against the feed's own address. */
const resolved = (link: string | undefined, feedUrl: string) => (link && URL.canParse(link, feedUrl) ? new URL(link, feedUrl).href : undefined);

/** The primary subtag of a language tag, as the signal stores it. */
const primary = (tag: string | undefined) => tag?.trim().toLowerCase().split('-', 1)[0];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ZONES: Record<string, string> = { GMT: '+00:00', UT: '+00:00', UTC: '+00:00', Z: '+00:00', EST: '-05:00', EDT: '-04:00', CST: '-06:00', CDT: '-05:00', MST: '-07:00', MDT: '-06:00', PST: '-08:00', PDT: '-07:00' };
const RFC_822 = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)\s+([A-Z]{1,3}|[+-]\d{4})$/;

/** An RSS date as ISO 8601, or `undefined`. A two-digit year or an unknown zone is not guessed. */
function rssDate(value: string | undefined): string | undefined {
  const parts = RFC_822.exec(value ?? '');
  if (!parts) return undefined;
  const [, day, name, year, time, zone] = parts as unknown as string[];
  const month = MONTHS.indexOf(name!.toLowerCase()) + 1;
  const offset = /^[+-]/.test(zone!) ? `${zone!.slice(0, 3)}:${zone!.slice(3)}` : ZONES[zone!];
  return month && offset ? `${year}-${String(month).padStart(2, '0')}-${day!.padStart(2, '0')}T${time}${offset}` : undefined;
}

interface Entry {
  id: string | undefined;
  title: string | undefined;
  url: string | undefined;
  excerpt: string | undefined;
  eventDate: string | undefined;
}

function rssEntry(item: FeedElement, feedUrl: string): Entry {
  const guid = child(item, 'guid');
  const id = guid?.text.trim() || undefined;
  // RSS 2.0: a guid is the item's address unless it says it is not.
  const permalink = id && guid!.attributes.get('isPermaLink') !== 'false' && /^https?:\/\//i.test(id) ? id : undefined;
  return {
    id,
    title: textOf(item, 'title'),
    url: resolved(textOf(item, 'link') ?? permalink, feedUrl),
    excerpt: excerptOf(textOf(item, 'description'), true),
    // A Dublin Core date is already ISO 8601; `normalizeSignal` reads it strictly.
    eventDate: rssDate(textOf(item, 'pubDate')) ?? textOf(item, 'dc:date'),
  };
}

/** `prefix` is the namespace prefix the document gives Atom, usually none. */
function atomEntry(entry: FeedElement, prefix: string, feedUrl: string): Entry {
  const link = entry.children.find((element) => element.name === `${prefix}link` && (element.attributes.get('rel') ?? 'alternate') === 'alternate');
  const plain = (name: string) => {
    const element = child(entry, `${prefix}${name}`);
    const type = element?.attributes.get('type') ?? 'text';
    // XHTML is nested elements, whose text order is not kept: unknown rather than rearranged.
    if (!element || type === 'xhtml') return { text: undefined, html: false };
    return { text: element.text.trim() || undefined, html: type === 'html' };
  };
  const title = plain('title');
  const summary = plain('summary');
  return {
    id: textOf(entry, `${prefix}id`),
    title: title.html && title.text ? pageText(title.text, 'text/html') : title.text,
    url: resolved(link?.attributes.get('href'), feedUrl),
    excerpt: excerptOf(summary.text, summary.html),
    eventDate: textOf(entry, `${prefix}published`) ?? textOf(entry, `${prefix}updated`),
  };
}

export interface Feed {
  /** In document order; `null` where an item has no usable title or address. */
  items: Array<NormalizedSignal | null>;
  /** How many items the document held, those past the limit included. */
  total: number;
}

/** `null` if the document is not a feed. `feedUrl` is where it was read, for relative links. */
export function readFeed(root: FeedElement, sourceId: string, feedUrl: string): Feed | null {
  let entries: FeedElement[];
  let read: (entry: FeedElement) => Entry;
  let language: string | undefined;
  const atom = /^([A-Za-z_][\w.-]*:)?feed$/.exec(root.name);
  if (atom) {
    const prefix = atom[1] ?? '';
    entries = root.children.filter((element) => element.name === `${prefix}entry`);
    read = (entry) => atomEntry(entry, prefix, feedUrl);
    language = primary(root.attributes.get('xml:lang'));
  } else {
    const channel = child(root, 'channel');
    // RSS 2.0 holds its items in the channel; RSS 1.0 beside it.
    const holder = root.name === 'rss' ? channel : root.name === 'rdf:RDF' ? root : undefined;
    if (!holder || !channel) return null;
    entries = holder.children.filter((element) => element.name === 'item');
    read = (item) => rssEntry(item, feedUrl);
    language = primary(textOf(channel, 'language') ?? textOf(channel, 'dc:language'));
  }
  return {
    total: entries.length,
    items: entries.slice(0, FEED_MAX_ITEMS).map((element) => {
      const { id, title, url, excerpt, eventDate } = read(element);
      return title && url
        ? normalizeSignal({ sourceId, externalId: id && id.length <= MAX_ID ? id : undefined, title, url, excerpt, eventDate, language })
        : null;
    }),
  };
}
