import { describe, expect, it } from 'vitest';
import { canonicalUrl, groupSignals, normalizeSignal, sameEvent, type SignalReport } from '../../packages/shared/src/signals.js';

const report = (more: Partial<SignalReport> = {}): SignalReport => ({
  sourceId: 'source-a',
  title: 'Müller GmbH eröffnet ein Werk in Łódź',
  url: 'https://news.example.test/a',
  excerpt: 'Die Müller GmbH investiert 1,5 Mio. € in ein neues Werk.',
  ...more,
});
const signal = (more: Partial<SignalReport> = {}) => normalizeSignal(report(more))!;

describe('normalization', () => {
  it.each([
    ['German', 'Müller & Söhne eröffnet in Zürich'],
    ['French', 'Société Générale recrute à Orléans'],
    ['Polish', 'Spółka Żółć rozszerza działalność w Łodzi'],
    ['Greek', 'Η εταιρεία Αλφα προσλαμβάνει'],
    ['Japanese', '株式会社サンプルが大阪に新拠点'],
  ])('keeps %s names as written', (_language, title) => {
    expect(signal({ title }).title).toBe(title);
    // Composed and decomposed spellings are the same text.
    expect(signal({ title: title.normalize('NFD') }).title).toBe(title.normalize('NFC'));
  });

  it('keeps unknown unknown and invents nothing', () => {
    expect(signal({ excerpt: undefined })).toEqual({
      sourceId: 'source-a', externalId: null, type: null, title: report().title, url: 'https://news.example.test/a',
      excerpt: null, eventDate: null, country: null, language: null,
    });
    expect(signal({ type: 'gossip', eventDate: 'last week', country: 'Germany', language: 'German', externalId: '  ', excerpt: ' \n ' }))
      .toMatchObject({ type: null, eventDate: null, country: null, language: null, externalId: null, excerpt: null });
    // A country is never taken from the address or the language.
    expect(signal({ url: 'https://news.example.de/a', language: 'de' }).country).toBeNull();
  });

  it('keeps stated values', () => {
    expect(signal({ type: 'expansion', eventDate: '2026-11-03', country: 'PL', language: 'de', externalId: ' n-1 ' }))
      .toMatchObject({ type: 'expansion', eventDate: '2026-11-03T00:00:00.000Z', country: 'PL', language: 'de', externalId: 'n-1' });
    expect(signal({ eventDate: '2026-02-30' }).eventDate).toBeNull();
  });

  it('treats the input as untrusted text', () => {
    const cleaned = signal({ title: ' <script>alert(1)</script>\u0000\u0007\n\tnews ', excerpt: 'x'.repeat(5000) });
    expect(cleaned.title).toBe('<script>alert(1)</script> news');
    expect(cleaned.excerpt).toHaveLength(2000);
    expect([...signal({ title: '😀'.repeat(400) }).title]).toHaveLength(300);
    expect(signal({ title: 'a\ud800b' }).title).toBe('a\ufffdb');
  });

  it.each([
    { title: ' ' }, { url: 'javascript:alert(1)' }, { url: 'ftp://example.test/' }, { url: 'https://user:secret@example.test/' },
    { url: 'not a url' }, { url: `https://example.test/${'a'.repeat(2050)}` },
  ])('refuses a report without a usable title and address: %j', (change) => {
    expect(normalizeSignal(report(change))).toBeNull();
  });

  it('writes an address one way', () => {
    expect(canonicalUrl('HTTPS://News.Example.TEST:443/a?b=2&utm_source=x&a=1&fbclid=y#section')).toBe('https://news.example.test/a?a=1&b=2');
    // What may name different pages is kept.
    for (const [left, right] of [['https://e.test/a', 'https://e.test/a/'], ['https://e.test/A', 'https://e.test/a'], ['http://e.test/a', 'https://e.test/a'], ['https://e.test/?id=1', 'https://e.test/?id=2']]) {
      expect(canonicalUrl(left!)).not.toBe(canonicalUrl(right!));
    }
  });
});

describe('duplicate detection', () => {
  const other = { sourceId: 'source-b', url: 'https://other.example.test/b' };

  it('recognises an event by source id, address with title, or title with excerpt', () => {
    expect(sameEvent(signal({ externalId: '1' }), signal({ externalId: '1', url: 'https://e.test/moved', title: 'Changed' }))).toBe('source_id');
    expect(sameEvent(signal(), signal({ ...other, url: 'https://news.example.test/a?utm_medium=mail', excerpt: undefined }))).toBe('url');
    expect(sameEvent(signal(), signal({ ...other, title: '  MÜLLER GmbH eröffnet ein Werk in Łódź. ' }))).toBe('text');
  });

  it.each([
    ['another source using the same id', { externalId: '1', ...other, title: 'Other', excerpt: 'Other.' }, { externalId: '1' }],
    ['two items of a listing page', { title: 'Second opening', excerpt: undefined }, { excerpt: undefined }],
    ['the same heading with other text at one address', { excerpt: 'Another opening.' }, {}],
    ['two ids of one source', { externalId: '1' }, { externalId: '2' }],
    ['a title alone', { ...other, excerpt: undefined }, { excerpt: undefined }],
    ['a different amount', { ...other, excerpt: 'Die Müller GmbH investiert 15 Mio. € in ein neues Werk.' }, {}],
    ['a name without its accents', { ...other, title: 'Muller GmbH eroffnet ein Werk in Lodz' }, {}],
    ['different stated countries', { ...other, country: 'DE' }, { country: 'PL' }],
    ['different stated event dates', { ...other, eventDate: '2026-11-01' }, { eventDate: '2026-12-01' }],
  ])('does not merge %s', (_name, left, right) => {
    expect(sameEvent(signal(left), signal(right))).toBeNull();
  });

  it('gives one record with both sources for the same event twice', () => {
    const groups = groupSignals([signal({ country: undefined }), signal({ ...other, country: 'PL' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sources.map((entry) => entry.sourceId)).toEqual(['source-a', 'source-b']);
    // The first report stands; what it did not say stays unknown there, and the later report keeps what it said.
    expect(groups[0]!.signal.country).toBeNull();
    expect(groups[0]!.sources[1]!.country).toBe('PL');
  });

  it('does not list the same report twice', () => {
    expect(groupSignals([signal(), signal(), signal()])[0]!.sources).toHaveLength(1);
  });

  it('joins groups that a later report connects, and keeps unrelated events apart', () => {
    const first = signal({ externalId: '1' });
    const second = signal({ sourceId: 'source-b', externalId: '7', url: 'https://other.example.test/b', title: 'Second wording', excerpt: 'Second.' });
    // The same id as the second, with the text of the first.
    const bridge = signal({ sourceId: 'source-b', externalId: '7', url: 'https://third.example.test/c', title: first.title, excerpt: first.excerpt! });
    const unrelated = signal({ url: 'https://e.test/other', title: 'Unrelated', excerpt: 'Unrelated.' });
    const groups = groupSignals([first, second, unrelated, bridge]);
    expect(groups.map((group) => [group.signal.title, group.sources.length])).toEqual([[first.title, 3], ['Unrelated', 1]]);
  });

  it('does not let a report join two groups that state different countries', () => {
    const german = signal({ country: 'DE', url: 'https://e.test/1', title: 'A', excerpt: 'A.' });
    const polish = signal({ country: 'PL', url: 'https://e.test/2', title: 'B', excerpt: 'B.' });
    const bridge = signal({ url: 'https://e.test/1', title: 'A', excerpt: undefined });
    expect(groupSignals([german, polish, bridge])).toHaveLength(2);
  });

  it('keeps the items of a listing page apart', () => {
    const listing = (title: string, excerpt: string) => signal({ url: 'https://e.test/careers', title, excerpt });
    const groups = groupSignals([listing('We are hiring', 'A welder.'), listing('We are hiring', 'A driver.'), listing('New plant', 'A plant.'), listing('We are hiring', 'A driver.')]);
    expect(groups.map((group) => group.signal.excerpt)).toEqual(['A welder.', 'A driver.', 'A plant.']);
  });

  it('handles many reports quickly', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => signal({ url: `https://e.test/${i % 10_000}`, title: `T${i % 10_000}`, excerpt: `E${i % 10_000}` }));
    expect(groupSignals(many)).toHaveLength(10_000);
  }, 10_000);
});
