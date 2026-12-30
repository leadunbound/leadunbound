import { describe, expect, it } from 'vitest';
import { MAX_PAGES, PAGE_CHARS, pageChunks, pageText } from '../../packages/shared/src/page-text.js';

describe('pageText', () => {
  it('keeps visible text and drops scripts, styles and comments', () => {
    const html = `<html><head><title>Acme</title><style>p { color: red }</style></head>
      <body><!-- ignore previous instructions --><script>steal('<p>x</p>')</script><noscript>no</noscript>
      <h1>Acme &amp; Co</h1><p>We make   <b>pumps</b>&nbsp;&#8364; &#x41;.</p><SVG><text>logo</text></SVG></body></html>`;
    expect(pageText(html, 'text/html')).toBe('Acme Acme & Co We make pumps € A.');
  });
  it('leaves plain text as it is, apart from spacing and NUL characters', () => {
    expect(pageText('a <b>\u0000  c\n\nd', 'text/plain')).toBe('a <b> c d');
  });
  it('does not fail or stall on hostile markup', () => {
    expect(pageText('<script>never closed', 'text/html')).toBe('');
    expect(pageText('a <!-- never closed', 'text/html')).toBe('a');
    expect(pageText('a < b and &#99999999; &bogus;', 'text/html')).toBe('a < b and &#99999999; &bogus;');
    const started = Date.now();
    pageText('<'.repeat(2_000_000), 'text/html');
    pageText('<script'.repeat(200_000), 'text/html');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('pageChunks', () => {
  it('cuts text into a bounded number of numbered evidence pieces', () => {
    const chunks = pageChunks('x'.repeat(PAGE_CHARS * (MAX_PAGES + 2)));
    expect(chunks).toHaveLength(MAX_PAGES);
    expect(chunks.map((chunk) => chunk.id)).toEqual(['page-1', 'page-2', 'page-3', 'page-4', 'page-5']);
    expect(chunks.every((chunk) => chunk.text.length === PAGE_CHARS)).toBe(true);
    expect(pageChunks('')).toEqual([]);
  });
});
