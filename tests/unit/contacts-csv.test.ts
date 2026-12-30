import { describe, expect, it } from 'vitest';
import { CSV_LIMITS, ContactCsvError, dryRunContacts, neutralizeCell, readCsv, toCsv } from '../../packages/shared/src/csv.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const utf16 = (text: string, big = false) => {
  const out = Buffer.from(`\ufeff${text}`, 'utf16le');
  return big ? out.swap16() : out;
};
const failure = (input: Uint8Array) => {
  try {
    readCsv(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ContactCsvError);
    return (error as ContactCsvError).code;
  }
  return 'no error';
};
const mapping = { email: 'E-mail', firstName: 'First', lastName: 'Last', company: 'Company', country: 'Country', language: 'Language', companyDomain: 'Domain' };
const head = 'E-mail,First,Last,Company,Country,Language,Domain';

describe('dialects and encodings', () => {
  it.each([',', ';', '\t'])('reads %j separated files and says which', (delimiter) => {
    const file = readCsv(bytes(['name', 'city'].join(delimiter) + '\r\n' + ['"Jürgen, Sr.; x"', 'Łódź'].join(delimiter) + '\r\n'));
    expect(file).toMatchObject({ delimiter, encoding: 'utf-8', headers: ['name', 'city'], records: [{ line: 2, cells: ['Jürgen, Sr.; x', 'Łódź'] }] });
  });

  it.each([
    ['utf-8 with a mark', Buffer.from('\ufeffname\nΑλφα\n'), 'utf-8'],
    ['utf-16 little endian', utf16('name\nΑλφα\n'), 'utf-16le'],
    ['utf-16 big endian', utf16('name\nΑλφα\n', true), 'utf-16be'],
  ])('reads %s', (_name, input, encoding) => {
    expect(readCsv(input)).toMatchObject({ encoding, headers: ['name'], records: [{ cells: ['Αλφα'] }] });
  });

  it('reads quoted fields with quotes and line breaks, mixed line endings and blank lines', () => {
    const file = readCsv(bytes('a,b\r\n"say ""hi""","two\nlines"\n\nx,y\r"z",\r\n'));
    expect(file.records.map((record) => record.cells)).toEqual([['say "hi"', 'two\nlines'], ['x', 'y'], ['z', '']]);
    expect(file.records.map((record) => record.line)).toEqual([3, 5, 6]);
  });

  it.each([
    ['other encodings', Buffer.from([0x6e, 0x0a, 0xe4, 0x0a]), 'unsupported_encoding'],
    ['a NUL byte', bytes('a\nb\u0000\n'), 'unsupported_encoding'],
    ['an unclosed quote', bytes('a\n"b\n'), 'malformed'],
    ['a stray quote', bytes('a,b\nx"y,z\n'), 'malformed'],
    ['nothing', bytes(''), 'empty'],
    ['an empty header', bytes('a,,c\n1,2,3\n'), 'bad_header'],
    ['a repeated header', bytes('Email,email \n1,2\n'), 'bad_header'],
    ['a long header', bytes(`${'h'.repeat(101)}\nx\n`), 'bad_header'],
  ])('refuses %s', (_name, input, code) => {
    expect(failure(input)).toBe(code);
  });

  it('reports a line, never the content', () => {
    const error = (() => { try { readCsv(bytes('a\nok\n"synthetic-secret')); } catch (caught) { return caught as ContactCsvError; } })()!;
    expect(error.message).toBe('malformed');
    expect(error.line).toBeGreaterThan(0);
    expect(JSON.stringify(error)).not.toContain('synthetic-secret');
  });
});

describe('limits', () => {
  it('bounds the file, rows, columns and fields', () => {
    expect(failure(new Uint8Array(CSV_LIMITS.bytes + 1))).toBe('too_large');
    expect(readCsv(bytes(`a\n${'x\n'.repeat(CSV_LIMITS.rows)}`)).records).toHaveLength(CSV_LIMITS.rows);
    expect(failure(bytes(`a\n${'x\n'.repeat(CSV_LIMITS.rows + 1)}`))).toBe('too_many_rows');
    const columns = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join(',');
    expect(failure(bytes(`${columns(CSV_LIMITS.columns)}\n`))).toBe('no error');
    expect(failure(bytes(`${columns(CSV_LIMITS.columns + 1)}\n`))).toBe('too_many_columns');
    expect(failure(bytes(`a\n${columns(CSV_LIMITS.columns + 1)}\n`))).toBe('too_many_columns');
    expect(failure(bytes(`a\n${'x'.repeat(CSV_LIMITS.fieldChars)}\n`))).toBe('no error');
    expect(failure(bytes(`a\n${'x'.repeat(CSV_LIMITS.fieldChars + 1)}\n`))).toBe('field_too_long');
    expect(failure(bytes(`a\n"${'x\n'.repeat(100_000)}`))).toBe('field_too_long');
  });
});

describe('dry run', () => {
  const run = (rows: string, map: Record<string, string> = mapping) => dryRunContacts(bytes(`${head}\n${rows}`), map);

  it('maps the chosen columns and keeps unknown values unknown', () => {
    const result = run('Anna@Example.TEST, Anna ,Müller,Müller GmbH,de,DE,müller.example\n,Zoé,,,,,\n');
    expect(result.summary).toEqual({ total: 2, ready: 2, rejected: 0 });
    expect(result.rows[0]!.contact).toEqual({
      email: 'anna@example.test', firstName: 'Anna', lastName: 'Müller', jobTitle: null, company: 'Müller GmbH',
      companyDomain: 'xn--mller-kva.example', country: 'DE', language: 'de', verification: 'unverified',
    });
    expect(result.rows[1]!.contact).toEqual({
      email: null, firstName: 'Zoé', lastName: null, jobTitle: null, company: null, companyDomain: null, country: null, language: null, verification: 'unverified',
    });
  });

  it('derives nothing from another value', () => {
    const [row] = dryRunContacts(bytes('E-mail,Name\nanna.mueller@firma.example.test,Anna Müller\n'), { email: 'E-mail', lastName: 'Name' }).rows;
    expect(row!.contact).toMatchObject({ lastName: 'Anna Müller', firstName: null, company: null, companyDomain: null, country: null });
  });

  it.each([
    ['not-an-address,A,B,,,,', 'email', 'invalid'], [',A,,,Germany,,', 'country', 'invalid'], [',A,,,,German,', 'language', 'invalid'],
    [',A,,,,,not a domain', 'companyDomain', 'invalid'], [',,,Acme,DE,,', null, 'no_identity'], ['a@example.test,A', null, 'column_count'],
    ['a@example.test,A,B,C,DE,de,x.example,extra', null, 'column_count'],
  ])('rejects the row %s and says why', (line, field, problem) => {
    const result = run(`${line}\n`);
    expect(result.rows[0]!.problems).toContainEqual({ field, problem });
    expect(result.summary).toEqual({ total: 1, ready: 0, rejected: 1 });
  });

  it('rejects a repeated address in one file', () => {
    const result = run('a@example.test,A,,,,,\nA@EXAMPLE.TEST,B,,,,,\n');
    expect(result.summary).toEqual({ total: 2, ready: 1, rejected: 1 });
    expect(result.rows[1]!.problems).toEqual([{ field: 'email', problem: 'duplicate' }]);
  });

  it('lists the columns it ignores and refuses a mapping that does not fit', () => {
    expect(dryRunContacts(bytes('E-mail,Notes\na@example.test,x\n'), { email: 'E-mail' }).unmapped).toEqual(['Notes']);
    for (const map of [{ email: 'Missing' }, { nickname: 'E-mail' }, {}, { email: 'E-mail', firstName: 'E-mail' }]) {
      expect(() => dryRunContacts(bytes('E-mail\na@example.test\n'), map as Record<string, string>)).toThrow('bad_mapping');
    }
  });

  it('keeps a formula as the text that was given', () => {
    const [row] = run(',=HYPERLINK("x"),,,,,\n'.replace('=HYPERLINK("x")', '"=HYPERLINK(""x"")"')).rows;
    expect(row!.contact.firstName).toBe('=HYPERLINK("x")');
  });
});

describe('export safety', () => {
  it.each(['=1+1', '+30 210', '-2', '@SUM(A1)', '\tx', '\rx', '\nx', '  =1', '＝1', '＋1', '－1', '＠a'])('neutralizes %j', (value) => {
    expect(neutralizeCell(value)).toBe(`'${value}`);
  });

  it.each(['', 'Anna', 'a=b', 'x-1', 'anna@example.test', "'quoted"])('leaves %j alone', (value) => {
    expect(neutralizeCell(value)).toBe(value);
  });

  it('writes every cell quoted and neutralized, headers included, and reads back', () => {
    const out = toCsv(['=name', 'note'], [['say "hi", then; go', '=cmd|x'], [null, 'two\nlines']]);
    expect(out).toBe('"\'=name","note"\r\n"say ""hi"", then; go","\'=cmd|x"\r\n"","two\nlines"\r\n');
    expect(readCsv(bytes(out)).records.map((record) => record.cells)).toEqual([['say "hi", then; go', "'=cmd|x"], ['', 'two\nlines']]);
  });
});
