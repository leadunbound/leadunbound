/**
 * The text rules that read what other people write take time in proportion to its length. The limit is generous, so
 * that a slow machine passes and a pattern that backtracks does not.
 */
import { describe, expect, it } from 'vitest';
import { withoutNames } from '../../apps/api/src/qualification-service.js';
import { senderName } from '../../apps/worker/src/mail.js';
import { sizeRange } from '../../packages/shared/src/icp-match.js';
import { draftProblem } from '../../packages/shared/src/outreach.js';

const LONG = 100_000;
const quickly = (work: () => unknown) => {
  const started = performance.now();
  const result = work();
  expect(performance.now() - started).toBeLessThan(1_000);
  return result;
};

describe('names, addresses and domains are taken out of free text', () => {
  it('removes each form', () => {
    const cases: Array<[string, string]> = [
      ['Write to ada.lovelace@acme.example.test.', 'Write to [removed]'],
      ['See https://www.acme.example.test/a?b=c, then acme.de', 'See [removed] then [removed]'],
      ['(acme.co.uk) and ACME.IO/x', '([removed]) and [removed]'],
      ['a@b.test@c.test', '[removed]@[removed]'],
      ['münchen.example and ümlaut.de', '[removed] and [removed]'],
      ['under_score.com, two..dots.org', 'under_[removed], two..[removed]'],
      ['Ada Lovelace of Acme wrote version 2.5, e.g. today.', '[removed] of [removed] wrote version 2.5, e.g. today.'],
    ];
    for (const [text, expected] of cases) expect(withoutNames(text, ['Ada Lovelace', 'Acme']), text).toBe(expected);
  });

  it.each([
    ['one unbroken run', 'a'.repeat(LONG)],
    ['hyphenated', 'a-'.repeat(LONG / 2)],
    ['dotted, never a domain', `${'a.'.repeat(LONG / 2)}1`],
    ['non-ASCII between ASCII', 'aü'.repeat(LONG / 2)],
    ['many at signs', 'a@'.repeat(LONG / 2)],
  ])('stays quick on %s', (_, text) => {
    quickly(() => withoutNames(text, ['Acme']));
  });
});

describe('a draft that names another sender is stopped', () => {
  it('finds a header at the start of any line, however it is indented', () => {
    for (const text of ['From: a', 'x\nbcc: a', 'x\n\n \t cc: a', 'x\r\n  Reply-To: a', 'x\n\r sender: a']) {
      expect(draftProblem(text), JSON.stringify(text)).toBe('Use the configured sender only');
    }
    for (const text of ['Greetings from: the team', 'x\nfrom : a', 'Accurate: yes']) expect(draftProblem(text), text).toBeNull();
  });

  it('stays quick on many empty lines', () => {
    expect(quickly(() => draftProblem(`a${'\n'.repeat(LONG)}a`))).toBeNull();
  });
});

describe('company sizes', () => {
  it('ignores the unit and the space before it', () => {
    expect(sizeRange('50-200 employees')).toEqual([50, 200]);
    expect(sizeRange(' 500+  \t people ')).toEqual([500, Infinity]);
    expect(sizeRange('10staff')).toBeNull();
  });

  it('stays quick on a long run of blanks', () => {
    expect(quickly(() => sizeRange(`1${' '.repeat(LONG)}a`))).toBeNull();
  });
});

describe('the sender’s display name', () => {
  it('is what precedes the address', () => {
    expect(senderName('Demo Sender <demo@example.test>')).toBe('Demo Sender');
    expect(senderName('demo@example.test')).toBe('demo@example.test');
    expect(senderName('<demo@example.test>')).toBe('');
  });

  it('stays quick on a long run of blanks', () => {
    quickly(() => senderName(`a${' '.repeat(LONG)}`));
  });
});
