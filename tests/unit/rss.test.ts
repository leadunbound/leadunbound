/** PG-16: synthetic feeds only, parsed by the real XML parser. */
import { describe, expect, it } from 'vitest';
import { FEED_MAX_EXCERPT, FEED_MAX_ITEMS, readFeed } from '@osp/shared/rss';
import { parseXml } from '../../apps/worker/src/safe-xml.js';

const FEED = 'https://news.example.test/feeds/all.xml';
const read = (xml: string) => readFeed(parseXml(xml), 'source-1', FEED);
const rss = (items: string, channel = '') => `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Synthetic</title>${channel}${items}</channel></rss>`;
const item = (inner: string) => `<item>${inner}</item>`;
const only = (xml: string) => read(xml)!.items[0]!;

describe('RSS 2.0', () => {
  it('maps title, link, id, date, excerpt and the stated language, and leaves the rest unknown', () => {
    const xml = rss(
      item(
        '<title>Acme opens a plant</title><link>https://news.example.test/a?utm_source=x</link><guid isPermaLink="false">n-1</guid>' +
          '<pubDate>Tue, 15 Dec 2026 09:30:00 +0100</pubDate><description>&lt;p&gt;A new &lt;b&gt;plant&lt;/b&gt; &amp;amp; jobs.&lt;/p&gt;</description>',
      ),
      '<language>en-GB</language>',
    );
    expect(only(xml)).toEqual({
      sourceId: 'source-1',
      externalId: 'n-1',
      type: null,
      title: 'Acme opens a plant',
      url: 'https://news.example.test/a',
      excerpt: 'A new plant & jobs.',
      eventDate: '2026-12-15T08:30:00.000Z',
      country: null,
      language: 'en',
    });
  });

  it('takes no author, contributor or full article', () => {
    const xml = rss(
      item(
        '<title>T</title><link>https://news.example.test/b</link><author>erika@example.test (Erika Beispiel)</author><dc:creator>Max Beispiel</dc:creator>' +
          '<content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[Full article naming Max Beispiel]]></content:encoded>',
      ),
    );
    expect(JSON.stringify(only(xml))).not.toContain('Beispiel');
    expect(only(xml).excerpt).toBeNull();
  });

  it('keeps an excerpt, not an article, and drops scripts from it', () => {
    const xml = rss(item(`<title>T</title><link>https://news.example.test/c</link><description><![CDATA[<script>steal()</script>${'word '.repeat(1000)}]]></description>`));
    const { excerpt } = only(xml);
    expect([...excerpt!].length).toBeLessThanOrEqual(FEED_MAX_EXCERPT);
    expect(excerpt).toMatch(/^word word/);
  });

  it('uses a permalink guid as the address, resolves a relative one, and refuses other schemes', () => {
    expect(only(rss(item('<title>T</title><guid>https://news.example.test/g</guid>'))).url).toBe('https://news.example.test/g');
    expect(only(rss(item('<title>T</title><link>/relative</link>'))).url).toBe('https://news.example.test/relative');
    expect(read(rss(item('<title>T</title><link>javascript:alert(1)</link>')))!.items).toEqual([null]);
    expect(read(rss(item('<title>T</title><guid isPermaLink="false">https://news.example.test/g</guid>')))!.items).toEqual([null]);
    expect(read(rss(item('<link>https://news.example.test/untitled</link>')))!.items).toEqual([null]);
  });

  it.each([
    ['Tue, 15 Dec 2026 09:30:00 GMT', '2026-12-15T09:30:00.000Z'],
    ['15 Dec 2026 09:30 EST', '2026-12-15T14:30:00.000Z'],
    ['31 Feb 2026 09:30:00 GMT', null],
    ['15 Dec 26 09:30:00 GMT', null],
    ['next week', null],
  ])('reads the date %s strictly', (given, expected) => {
    expect(only(rss(item(`<title>T</title><link>https://news.example.test/d</link><pubDate>${given}</pubDate>`))).eventDate).toBe(expected);
  });

  it('does not keep an id too long to compare whole', () => {
    expect(only(rss(item(`<title>T</title><link>https://news.example.test/e</link><guid isPermaLink="false">${'x'.repeat(201)}</guid>`))).externalId).toBeNull();
  });

  it('reads no more than the limit and says how many the feed held', () => {
    const many = Array.from({ length: FEED_MAX_ITEMS + 5 }, (_, n) => item(`<title>T${n}</title><link>https://news.example.test/${n}</link>`)).join('');
    const found = read(rss(many))!;
    expect([found.items.length, found.total]).toEqual([FEED_MAX_ITEMS, FEED_MAX_ITEMS + 5]);
  });
});

describe('Atom and RSS 1.0', () => {
  it('maps an Atom entry: the alternate link, the publication date and the summary only', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="de"><author><name>Erika Beispiel</name></author><entry>
      <title type="html">Werk &amp;amp; Stellen</title><id>urn:uuid:1</id>
      <link rel="self" href="https://news.example.test/self"/><link rel="alternate" href="/x"/>
      <updated>2026-12-20T10:00:00Z</updated><published>2026-12-10T10:00:00+01:00</published>
      <summary type="html">&lt;p&gt;Kurz.&lt;/p&gt;</summary><content type="html">Erika Beispiel schreibt alles.</content></entry></feed>`;
    expect(only(xml)).toMatchObject({ externalId: 'urn:uuid:1', title: 'Werk & Stellen', url: 'https://news.example.test/x', excerpt: 'Kurz.', eventDate: '2026-12-10T09:00:00.000Z', language: 'de' });
  });

  it('takes the update date when no publication date is given, and no excerpt from XHTML', () => {
    const xml = `<atom:feed xmlns:atom="http://www.w3.org/2005/Atom"><atom:entry><atom:title>T</atom:title><atom:link href="https://news.example.test/y"/>
      <atom:updated>2026-12-20T10:00:00Z</atom:updated><atom:summary type="xhtml"><div>Mixed</div></atom:summary></atom:entry></atom:feed>`;
    expect(only(xml)).toMatchObject({ url: 'https://news.example.test/y', excerpt: null, eventDate: '2026-12-20T10:00:00.000Z', language: null });
  });

  it('maps an RSS 1.0 item', () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>S</title></channel>
      <item><title>T</title><link>https://news.example.test/z</link><dc:date>2026-12-01</dc:date><description>Short</description></item></rdf:RDF>`;
    expect(only(xml)).toMatchObject({ url: 'https://news.example.test/z', eventDate: '2026-12-01T00:00:00.000Z', excerpt: 'Short' });
  });

  it('is not a feed otherwise', () => {
    for (const xml of ['<html><body/></html>', '<rss version="2.0"/>']) expect(read(xml)).toBeNull();
  });
});
