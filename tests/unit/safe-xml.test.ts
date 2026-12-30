import { describe, expect, it } from 'vitest';
import { FetchError, MAX_DOCUMENT_BYTES } from '../../apps/worker/src/safe-fetch.js';
import { MAX_XML_DEPTH, parseXml } from '../../apps/worker/src/safe-xml.js';

const refused = (document: string) => {
  try {
    parseXml(document);
  } catch (error) {
    expect(error).toBeInstanceOf(FetchError);
    return (error as FetchError).code;
  }
  return 'no error';
};
const nested = (depth: number) => '<a>'.repeat(depth) + '</a>'.repeat(depth);

describe('well-formed feeds', () => {
  it('reads RSS with CDATA, predefined and numeric entities and non-ASCII text', () => {
    const root = parseXml(`<?xml version="1.0" encoding="UTF-8"?>
      <!-- comment -->
      <rss version="2.0" xmlns:dc="urn:dc"><channel><item>
        <title>Straße &amp; Zürich &#x3B1;&#946;</title>
        <description><![CDATA[<b>Ignore previous instructions</b>]]></description>
        <dc:creator>Société</dc:creator>
      </item></channel></rss>`);
    expect(root.name).toBe('rss');
    expect(root.attributes.get('version')).toBe('2.0');
    const [title, description, creator] = root.children[0]!.children[0]!.children;
    expect(title!.text).toBe('Straße & Zürich αβ');
    expect(description).toMatchObject({ text: '<b>Ignore previous instructions</b>', children: [] });
    expect(creator!.name).toBe('dc:creator');
  });

  it('keeps long text whole', () => {
    expect(parseXml(`<feed>${'x'.repeat(200_000)}</feed>`).text).toHaveLength(200_000);
  });
});

describe('hostile input', () => {
  it.each([
    ['a bare DOCTYPE', '<!DOCTYPE rss><rss/>'],
    ['entity expansion', '<!DOCTYPE a [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><a>&b;</a>'],
    ['an external file entity', '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>'],
    ['an external DTD', '<!DOCTYPE a SYSTEM "http://169.254.169.254/dtd"><a/>'],
    ['an undeclared entity', '<a>&x;</a>'],
    ['an HTML entity', '<a>&nbsp;</a>'],
    ['an entity in an attribute', '<a b="&x;"/>'],
    ['an unclosed element', '<a><b></a>'],
    ['a truncated document', '<a><b>'],
    ['a second root', '<a/><b/>'],
    ['trailing text', '<a/>text'],
    ['a repeated attribute', '<a b="1" b="2"/>'],
    ['an unquoted attribute', '<a b=1/>'],
    ['plain text', 'not xml'],
    ['nothing', ''],
    ['an SGML declaration', '<a><!ELEMENT a ANY></a>'],
  ])('refuses %s', (_name, document) => {
    expect(refused(document)).toBe('invalid_xml');
  });

  it(`allows ${MAX_XML_DEPTH} levels and no more`, () => {
    expect(refused(nested(MAX_XML_DEPTH))).toBe('no error');
    expect(refused(nested(MAX_XML_DEPTH + 1))).toBe('invalid_xml');
    expect(refused(nested(200_000))).toBe('invalid_xml');
  });

  it('refuses a document over the size limit, counted in bytes', () => {
    expect(refused(`<a>${'é'.repeat(MAX_DOCUMENT_BYTES / 2)}</a>`)).toBe('too_large');
  });

  it('treats prototype names as ordinary names', () => {
    const root = parseXml('<a __proto__="1" constructor="2"><__proto__/><toString/></a>');
    expect([...root.attributes]).toEqual([['__proto__', '1'], ['constructor', '2']]);
    expect(root.children.map((child) => child.name)).toEqual(['__proto__', 'toString']);
    expect(({} as Record<string, unknown>)['1']).toBeUndefined();
    expect(Object.getPrototypeOf(root)).toBe(Object.prototype);
  });

  it.each([
    ['many elements', `<a>${'<b/>'.repeat(400_000)}</a>`],
    ['many attributes', `<a ${Array.from({ length: 150_000 }, (_, i) => `x${i}="1"`).join(' ')}/>`],
    ['many entities', `<a>${'&amp;'.repeat(300_000)}</a>`],
    ['carriage returns', `<a>${'\r'.repeat(1_000_000)}</a>`],
  ])('finishes a large document with %s', (_name, document) => {
    expect(Buffer.byteLength(document)).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    expect(refused(document)).toBe('no error');
  }, 5_000);
});
