/** SF-10: the visible text of a fetched page. Untrusted markup, so one pass with no backtracking patterns. */
export const PAGE_CHARS = 4000;
export const MAX_PAGES = 5;

/** Elements whose content is not text a visitor reads. */
const HIDDEN = /<(script|style|noscript|template|svg)(?=[\s/>])/iy;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? entity;
    const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

function stripMarkup(html: string): string {
  const parts: string[] = [];
  let done = 0;
  let at = html.indexOf('<');
  while (at !== -1) {
    let end: number;
    if (html.startsWith('<!--', at)) {
      const close = html.indexOf('-->', at + 4);
      end = close === -1 ? html.length : close + 3;
    } else if (/[a-z/!?]/i.test(html[at + 1] ?? '')) {
      HIDDEN.lastIndex = at;
      const hidden = HIDDEN.exec(html)?.[1];
      let from = at;
      if (hidden) {
        const closing = new RegExp(`</${hidden}`, 'gi');
        closing.lastIndex = at;
        from = closing.exec(html)?.index ?? html.length;
      }
      // With no `>` left there is none for any later tag either: the rest is dropped at once.
      const close = html.indexOf('>', from);
      end = close === -1 ? html.length : close + 1;
    } else {
      at = html.indexOf('<', at + 1);
      continue;
    }
    parts.push(html.slice(done, at), ' ');
    done = end;
    at = html.indexOf('<', end);
  }
  parts.push(html.slice(done));
  return parts.join('');
}

export function pageText(body: string, contentType: string): string {
  const text = contentType === 'text/plain' ? body : decode(stripMarkup(body));
  return text.replaceAll('\u0000', '').replace(/\s+/g, ' ').trim();
}

/** Numbered pieces that an analysis can cite. Text past the last piece is left out. */
export function pageChunks(text: string): Array<{ id: string; text: string }> {
  return Array.from({ length: Math.min(MAX_PAGES, Math.ceil(text.length / PAGE_CHARS)) }, (_, index) => ({
    id: `page-${index + 1}`,
    text: text.slice(index * PAGE_CHARS, (index + 1) * PAGE_CHARS),
  }));
}
