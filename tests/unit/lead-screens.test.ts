import { describe, expect, it } from 'vitest';
import { CONTACT_FIELDS as SERVER_FIELDS, readCsv } from '../../packages/shared/src/csv.js';
import {
  CONTACT_FIELDS,
  addresses,
  csvHeaders,
  eligibilityText,
  filterContacts,
  guessMapping,
  personName,
  toBase64,
  type Contact,
} from '../../apps/web/src/lib/leads.js';

const contact = (more: Partial<Contact> = {}): Contact => ({
  id: 'c1',
  email: 'ada@example.test',
  firstName: 'Ada',
  lastName: 'Synthetic',
  jobTitle: 'Intern',
  companyId: 'co',
  country: null,
  countrySource: null,
  language: null,
  languageSource: null,
  verification: 'unverified',
  firstOrigin: 'manual',
  collectedAt: '2026-12-01T00:00:00.000Z',
  retentionUntil: '2027-12-01T00:00:00.000Z',
  ...more,
});

describe('contacts', () => {
  it('names a person only from what is recorded', () => {
    expect(personName(contact())).toBe('Ada Synthetic');
    expect(personName(contact({ firstName: null, lastName: null }))).toBe('ada@example.test');
    expect(personName(contact({ firstName: null, lastName: null, email: null }))).toBe('Name unknown');
  });

  it('filters on name, address, title and company, and on verification', () => {
    const items = [contact(), contact({ id: 'c2', firstName: 'Grace', email: null, jobTitle: null, companyId: null, verification: 'syntax_only' })];
    const names = new Map([['co', 'Synthetic Filters']]);
    const ids = (q: string, verification = '') => filterContacts(items, names, { q, verification }).map((entry) => entry.id);
    expect(ids('')).toEqual(['c1', 'c2']);
    expect(ids('FILTERS')).toEqual(['c1']);
    expect(ids('intern')).toEqual(['c1']);
    expect(ids('grace')).toEqual(['c2']);
    expect(ids('', 'syntax_only')).toEqual(['c2']);
  });

  it('takes the addresses of the selection and counts those without one', () => {
    expect(addresses([contact(), contact({ id: 'c2', email: null })])).toEqual({ emails: ['ada@example.test'], without: 1 });
  });

  it('never says a contact is eligible', () => {
    expect(eligibilityText(undefined)).toBe('Unknown: no permission to contact');
    expect(eligibilityText('unknown')).toBe('Unknown: no permission to contact');
    expect(eligibilityText('eligible')).toBe('Eligible under the recorded permission');
    expect(eligibilityText('ineligible')).toBe('Not eligible: no permission to contact');
    expect(eligibilityText('suppressed')).toBe('Suppressed: on the blocklist');
  });
});

describe('the import file', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('reads the header line as the server does', () => {
    for (const text of [
      'email,firstName,"Job, title"\r\na@example.test,A,B\r\n',
      'email;first name;company\na@example.test;A;B\n',
      '\uFEFFemail\tfirstName\na@example.test\tA\n',
      '"a ""quoted"" header",email\r"x",a@example.test\r',
      'email\na@example.test\n',
    ]) {
      const server = readCsv(bytes(text));
      expect(csvHeaders(bytes(text)), text).toEqual({ headers: server.headers, delimiter: server.delimiter });
    }
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...'email,name\n'].flatMap((letter) => [letter.charCodeAt(0), 0])]);
    expect(csvHeaders(utf16).headers).toEqual(['email', 'name']);
  });

  it('proposes a column only for a header that names the field', () => {
    expect(CONTACT_FIELDS).toEqual(SERVER_FIELDS);
    expect(guessMapping(['E-Mail', 'First name', 'Job_Title', 'Organisation'])).toEqual({ email: 'E-Mail', firstName: 'First name', jobTitle: 'Job_Title' });
  });

  it('encodes the whole file', () => {
    const big = new Uint8Array(200_000).map((_, index) => index % 251);
    expect(toBase64(big)).toBe(Buffer.from(big).toString('base64'));
  });
});
