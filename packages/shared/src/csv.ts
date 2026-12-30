/**
 * PG-07: contact CSV parsing, column mapping, dry run and export safety. Pure functions; nothing is stored.
 *
 * Read: UTF-8 (byte order mark optional) and UTF-16 with a mark; comma, semicolon or tab; `"` quoting with
 * doubled quotes; CRLF, LF or CR. Other encodings are refused rather than guessed.
 */
import { CsvError, parse } from 'csv-parse/sync';

export const CSV_LIMITS = { bytes: 5 * 1024 * 1024, rows: 10_000, columns: 50, fieldChars: 2_000, headerChars: 100 } as const;
const MAX_RECORD_SIZE = 65_536;
const DELIMITERS = [',', ';', '\t'] as const;
export type Delimiter = (typeof DELIMITERS)[number];

export type CsvFailure =
  | 'too_large'
  | 'too_many_rows'
  | 'too_many_columns'
  | 'field_too_long'
  | 'unsupported_encoding'
  | 'malformed'
  | 'bad_header'
  | 'bad_mapping'
  | 'empty';

/** A code and a line only: the content is personal data. */
export class ContactCsvError extends Error {
  constructor(
    readonly code: CsvFailure,
    readonly line: number | null = null,
  ) {
    super(code);
    this.name = 'ContactCsvError';
  }
}

export interface CsvFile {
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be';
  delimiter: Delimiter;
  headers: string[];
  /** `line` is the one the record ends on. */
  records: { line: number; cells: string[] }[];
}

function decode(input: Uint8Array): { text: string; encoding: CsvFile['encoding'] } {
  const encoding = input[0] === 0xff && input[1] === 0xfe ? 'utf-16le' : input[0] === 0xfe && input[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(input);
  } catch {
    throw new ContactCsvError('unsupported_encoding');
  }
  if (text.includes('\u0000')) throw new ContactCsvError('unsupported_encoding');
  return { text, encoding };
}

/** The separator used most in the header line, outside quotes; a comma if there is none. */
function delimiterOf(text: string): Delimiter {
  const counts: Record<Delimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < text.length && i < MAX_RECORD_SIZE; i++) {
    const character = text[i]!;
    if (character === '"') quoted = !quoted;
    else if (!quoted && (character === '\n' || character === '\r')) break;
    else if (!quoted && character in counts) counts[character as Delimiter]++;
  }
  return DELIMITERS.reduce((best, next) => (counts[next] > counts[best] ? next : best));
}

export function readCsv(input: Uint8Array, chosen?: Delimiter): CsvFile {
  if (input.byteLength > CSV_LIMITS.bytes) throw new ContactCsvError('too_large');
  const { text, encoding } = decode(input);
  const delimiter = chosen ?? delimiterOf(text);
  let parsed: { record: string[]; info: { lines: number } }[];
  try {
    parsed = parse(text, {
      delimiter,
      record_delimiter: ['\r\n', '\n', '\r'],
      skip_empty_lines: true,
      relax_column_count: true,
      max_record_size: MAX_RECORD_SIZE,
      // One past the header and the most rows, to know that there are more.
      to: CSV_LIMITS.rows + 2,
      info: true,
    }) as unknown as typeof parsed;
  } catch (error) {
    if (!(error instanceof CsvError)) throw new ContactCsvError('malformed');
    const line = typeof error.lines === 'number' ? error.lines : null;
    throw new ContactCsvError(error.code === 'CSV_MAX_RECORD_SIZE' ? 'field_too_long' : 'malformed', line);
  }
  if (!parsed.length) throw new ContactCsvError('empty');
  if (parsed.length > CSV_LIMITS.rows + 1) throw new ContactCsvError('too_many_rows');
  for (const { record, info } of parsed) {
    if (record.length > CSV_LIMITS.columns) throw new ContactCsvError('too_many_columns', info.lines);
    if (record.some((cell) => cell.length > CSV_LIMITS.fieldChars)) throw new ContactCsvError('field_too_long', info.lines);
  }
  const [first, ...rest] = parsed;
  const headers = first!.record.map((header) => header.trim());
  const distinct = new Set(headers.map((header) => header.normalize('NFC').toLowerCase()));
  if (distinct.size !== headers.length || headers.some((header) => !header || header.length > CSV_LIMITS.headerChars)) {
    throw new ContactCsvError('bad_header', first!.info.lines);
  }
  return { encoding, delimiter, headers, records: rest.map(({ record, info }) => ({ line: info.lines, cells: record })) };
}

export const CONTACT_FIELDS = ['email', 'firstName', 'lastName', 'jobTitle', 'company', 'companyDomain', 'country', 'language'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
/** Which column, by header, holds each field. */
export type ColumnMapping = Partial<Record<ContactField, string>>;

/** `null` means unknown. An imported address is never verified. */
export type ImportedContact = Record<ContactField, string | null> & { verification: 'unverified' };

export interface RowProblem {
  field: ContactField | null;
  problem: 'invalid' | 'duplicate' | 'no_identity' | 'column_count';
}

export interface DryRun {
  rows: { line: number; contact: ImportedContact; problems: RowProblem[] }[];
  /** Headers that no field takes. */
  unmapped: string[];
  summary: { total: number; ready: number; rejected: number };
}

function domainOf(value: string): string | null {
  const candidate = `http://${value}`;
  if (!URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  return url.pathname === '/' && !url.port && !url.username && !url.search && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/** The accepted spelling of a given value, or `null` if it is not one. */
const READERS: Record<ContactField, (value: string) => string | null> = {
  email: (value) => (value.length <= 254 && /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\].]+$/u.test(value) ? value.toLowerCase() : null),
  firstName: (value) => value,
  lastName: (value) => value,
  jobTitle: (value) => value,
  company: (value) => value,
  companyDomain: domainOf,
  country: (value) => (/^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : null),
  language: (value) => (/^[A-Za-z]{2,3}$/.test(value) ? value.toLowerCase() : null),
};

/** What an import would do, row by row, without doing it. Only mapped columns are read; nothing is derived. */
export function dryRunContacts(input: Uint8Array, mapping: ColumnMapping, delimiter?: Delimiter): DryRun {
  const file = readCsv(input, delimiter);
  const chosen = Object.entries(mapping) as [ContactField, string][];
  const columns = chosen.map(([field, header]) => [field, file.headers.indexOf(header)] as const);
  if (
    !chosen.length ||
    columns.some(([field, index]) => !CONTACT_FIELDS.includes(field) || index === -1) ||
    new Set(columns.map(([, index]) => index)).size !== columns.length
  ) {
    throw new ContactCsvError('bad_mapping');
  }
  const addresses = new Set<string>();
  const rows = file.records.map(({ line, cells }) => {
    const contact = { ...Object.fromEntries(CONTACT_FIELDS.map((field) => [field, null])), verification: 'unverified' } as ImportedContact;
    const problems: RowProblem[] = [];
    // With cells missing or added, a value may sit under the wrong header.
    if (cells.length !== file.headers.length) return { line, contact, problems: [{ field: null, problem: 'column_count' as const }] };
    for (const [field, index] of columns) {
      const value = cells[index]!.normalize('NFC').trim();
      if (!value) continue;
      contact[field] = READERS[field](value);
      if (contact[field] === null) problems.push({ field, problem: 'invalid' });
    }
    if (contact.email === null && contact.firstName === null && contact.lastName === null) problems.push({ field: null, problem: 'no_identity' });
    if (contact.email !== null) {
      if (addresses.has(contact.email)) problems.push({ field: 'email', problem: 'duplicate' });
      addresses.add(contact.email);
    }
    return { line, contact, problems };
  });
  const rejected = rows.filter((row) => row.problems.length).length;
  return {
    rows,
    unmapped: file.headers.filter((_header, index) => !columns.some(([, taken]) => taken === index)),
    summary: { total: rows.length, ready: rows.length - rejected, rejected },
  };
}

/** A spreadsheet runs a cell that starts like a formula; an apostrophe makes it text. */
export const neutralizeCell = (value: string): string => (/^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(value) ? `'${value}` : value);

/** Every export goes through this: all cells quoted and neutralized. */
export function toCsv(headers: readonly string[], rows: readonly (readonly (string | null)[])[]): string {
  return [headers, ...rows].map((row) => `${row.map((cell) => `"${neutralizeCell(cell ?? '').replace(/"/g, '""')}"`).join(',')}\r\n`).join('');
}
