/**
 * PG-14: whether recorded facts fit an ICP, by these rules
 * (docs/ICP-MATCHING.md). Pure and deterministic. An outcome with reasons: no score,
 * and nothing about whether anyone may be contacted.
 */
import { ICP_FIELDS, type IcpCriteria, type IcpField } from './icp.js';

export type IcpOutcome = 'match' | 'no_match' | 'unknown';

/** What is recorded about a signal or company. A field left out, `null` or empty is not known. */
export type IcpSubject = Partial<Record<IcpField, readonly string[] | null>>;

export interface IcpReason {
  field: IcpField;
  rule: 'required' | 'exclusion';
  /** For an exclusion, `match` means it was checked and does not apply. */
  outcome: IcpOutcome;
  /** The values the ICP states for this field and rule. */
  wanted: string[];
  /** The values recorded for this field. */
  found: string[];
  explanation: string;
}

export interface IcpResult {
  outcome: IcpOutcome;
  reasons: IcpReason[];
}

const NAMES: Record<IcpField, string> = {
  titles: 'role',
  countries: 'company country',
  industries: 'industry',
  companyTypes: 'company type',
  companySizes: 'company size',
};

/** Whole values only, ignoring case: a value that merely contains another is a different value. Sizes are ranges. */
const key = (value: string) => value.normalize('NFC').trim().toLowerCase();

type Range = readonly [number, number];
const COUNT = String.raw`(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})`;
const SPAN = new RegExp(String.raw`^${COUNT}(?:\s*(?:-|–|—|to)\s*${COUNT})?(\s*\+)?$`);
const BOUND = new RegExp(String.raw`^(<=|>=|≤|≥|<|>)\s*${COUNT}$`);
const count = (digits: string) => Number(digits.replaceAll(',', ''));

/** A headcount or range of headcounts: `120`, `50-200`, `500+`, `<10`. Anything else is not comparable. */
export function sizeRange(value: string): Range | null {
  // One blank, then trim: `\s+` before an end anchor is retried from every blank in a run of them.
  const text = key(value).replace(/\s(employees|people|staff)$/, '').trimEnd();
  const bound = BOUND.exec(text);
  if (bound) {
    const [, sign, digits] = bound;
    const limit = count(digits!);
    if (sign!.startsWith('>') || sign === '≥') return [sign === '>' ? limit + 1 : limit, Infinity];
    return sign === '<' ? (limit > 0 ? [0, limit - 1] : null) : [0, limit];
  }
  const span = SPAN.exec(text);
  if (!span) return null;
  const [, from, to, open] = span;
  if (open) return to ? null : [count(from!), Infinity];
  const range: Range = [count(from!), count(to ?? from!)];
  return range[0] <= range[1] ? range : null;
}

/** Whether a recorded value is one of the stated ones; `null` when that cannot be told. */
type Compare = (found: string) => boolean | null;

const exactly = (wanted: string[]): Compare => {
  const keys = new Set(wanted.map(key));
  return (found) => keys.has(key(found));
};

/** A recorded size is inside when the stated ranges cover all of it, and outside when it touches none. */
function bySize(wanted: string[]): Compare {
  const same = exactly(wanted);
  const stated = wanted.map(sizeRange);
  const ranges = stated.filter((range) => range !== null).sort((a, b) => a[0] - b[0]);
  const covered: Array<[number, number]> = [];
  for (const [from, to] of ranges) {
    const last = covered.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else covered.push([from, to]);
  }
  return (found) => {
    if (same(found)) return true;
    const range = sizeRange(found);
    if (!range) return null;
    if (covered.some(([from, to]) => from <= range[0] && range[1] <= to)) return true;
    // Partly inside, or a stated value that is not a number: neither answer is supported.
    const apart = covered.every(([from, to]) => range[1] < from || range[0] > to);
    return apart && ranges.length === stated.length ? false : null;
  };
}

function judge(field: IcpField, rule: IcpReason['rule'], wanted: string[], subject: IcpSubject): IcpReason {
  const found = (subject[field] ?? []).filter((value) => key(value) !== '');
  const compare = field === 'companySizes' ? bySize(wanted) : exactly(wanted);
  const compared = found.map((value) => [value, compare(value)] as const);
  const hits = compared.filter(([, result]) => result === true).map(([value]) => value);
  const name = NAMES[field];
  const reason = (outcome: IcpOutcome, explanation: string): IcpReason => ({ field, rule, outcome, wanted: [...wanted], found, explanation });
  if (!found.length) {
    return reason('unknown', `No ${name} is recorded${rule === 'exclusion' ? ', so the exclusion cannot be checked' : ''}`);
  }
  if (!hits.length && compared.some(([, result]) => result === null)) {
    return reason('unknown', `The ${name} ${found.join(', ')} cannot be compared with: ${wanted.join(', ')}`);
  }
  if (rule === 'exclusion') {
    return hits.length ? reason('no_match', `Excluded ${name}: ${hits.join(', ')}`) : reason('match', `No excluded ${name} applies to: ${found.join(', ')}`);
  }
  return hits.length ? reason('match', `Wanted ${name}: ${hits.join(', ')}`) : reason('no_match', `The ${name} ${found.join(', ')} is not one of: ${wanted.join(', ')}`);
}

/**
 * One ICP. Any failed criterion or applying exclusion is `no_match`. `match` needs at least one required
 * criterion, all of them met and every exclusion checked. Everything else is `unknown`.
 */
export function matchIcp(criteria: IcpCriteria, subject: IcpSubject): IcpResult {
  const reasons = [
    ...ICP_FIELDS.filter((field) => criteria[field].length).map((field) => judge(field, 'required', criteria[field], subject)),
    ...ICP_FIELDS.filter((field) => criteria.exclusions[field].length).map((field) => judge(field, 'exclusion', criteria.exclusions[field], subject)),
  ];
  if (reasons.some((reason) => reason.outcome === 'no_match')) return { outcome: 'no_match', reasons };
  const met = reasons.some((reason) => reason.rule === 'required') && reasons.every((reason) => reason.outcome === 'match');
  return { outcome: met ? 'match' : 'unknown', reasons };
}

/** With no ICP selected: `match` if any matches, `no_match` if all say so, else `unknown`. */
export function matchAnyIcp(
  icps: ReadonlyArray<{ id: string; criteria: IcpCriteria }>,
  subject: IcpSubject,
): { outcome: IcpOutcome; results: Array<IcpResult & { id: string }> } {
  const results = icps.map(({ id, criteria }) => ({ id, ...matchIcp(criteria, subject) }));
  const outcome = results.some((result) => result.outcome === 'match')
    ? 'match'
    : results.length && results.every((result) => result.outcome === 'no_match')
      ? 'no_match'
      : 'unknown';
  return { outcome, results };
}
