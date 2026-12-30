import { parser } from 'sax';
import { FetchError } from './fetch-error.js';
import { MAX_DOCUMENT_BYTES } from './safe-fetch.js';

export const MAX_XML_DEPTH = 64;

export interface XmlElement {
  name: string;
  /** A Map, because the names are untrusted. */
  attributes: ReadonlyMap<string, string>;
  children: XmlElement[];
  /** The direct text and CDATA of the element. Untrusted. */
  text: string;
}

/**
 * Parses an untrusted document. A DOCTYPE or other declaration is refused, so no entity is ever defined or
 * fetched; only the five XML entities and character references are read. Nothing is repaired.
 */
export function parseXml(document: string): XmlElement {
  if (Buffer.byteLength(document) > MAX_DOCUMENT_BYTES) throw new FetchError('too_large');
  const reader = parser(true, { strictEntities: true, position: false });
  const open: XmlElement[] = [];
  let root: XmlElement | undefined;
  const refuse = () => {
    throw new FetchError('invalid_xml');
  };
  const append = (text: string) => {
    const current = open.at(-1);
    if (current) current.text += text;
  };
  reader.onerror = refuse;
  reader.ondoctype = refuse;
  reader.onsgmldeclaration = refuse;
  reader.ontext = append;
  reader.oncdata = append;
  reader.onopentag = (tag) => {
    if (open.length >= MAX_XML_DEPTH) refuse();
    const element = { name: tag.name, attributes: new Map(Object.entries(tag.attributes as Record<string, string>)), children: [], text: '' };
    const parent = open.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    open.push(element);
  };
  reader.onclosetag = () => {
    open.pop();
  };
  try {
    reader.write(document).close();
  } catch {
    refuse();
  }
  return root ?? refuse();
}
