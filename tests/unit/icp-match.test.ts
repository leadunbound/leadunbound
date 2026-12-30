import { describe, expect, it } from 'vitest';
import { matchAnyIcp, matchIcp, sizeRange } from '../../packages/shared/src/icp-match.js';
import { EMPTY_CRITERIA, icpCriteriaSchema } from '../../packages/shared/src/icp.js';

const icp = (input: unknown) => icpCriteriaSchema.parse(input);
const outcome = (criteria: unknown, subject: Parameters<typeof matchIcp>[1]) => matchIcp(icp(criteria), subject).outcome;

describe('matchIcp', () => {
  const criteria = { countries: ['DE', 'AT'], industries: ['Water'] };

  it('matches only when every stated criterion is met', () => {
    expect(matchIcp(icp(criteria), { countries: ['DE'], industries: [' water '] })).toEqual({
      outcome: 'match',
      reasons: [
        { field: 'countries', rule: 'required', outcome: 'match', wanted: ['DE', 'AT'], found: ['DE'], explanation: 'Wanted company country: DE' },
        { field: 'industries', rule: 'required', outcome: 'match', wanted: ['Water'], found: [' water '], explanation: 'Wanted industry:  water ' },
      ],
    });
  });

  it('is no_match when a criterion fails, even if another is unknown', () => {
    const result = matchIcp(icp(criteria), { countries: ['FR'] });
    expect(result.outcome).toBe('no_match');
    expect(result.reasons.map((reason) => [reason.outcome, reason.explanation])).toEqual([
      ['no_match', 'The company country FR is not one of: DE, AT'],
      ['unknown', 'No industry is recorded'],
    ]);
  });

  it('treats a missing, null, empty or blank value as unknown, never as a failure', () => {
    for (const industries of [undefined, null, [], ['  ']]) {
      expect(outcome(criteria, { countries: ['DE'], industries }), JSON.stringify(industries)).toBe('unknown');
    }
    expect(outcome(criteria, {})).toBe('unknown');
  });

  it('compares whole values: near-misses do not match', () => {
    for (const industry of ['Waters', 'Water utilities', 'Wate']) expect(outcome({ industries: ['Water'] }, { industries: [industry] }), industry).toBe('no_match');
    expect(outcome({ titles: ['CTO'] }, { titles: ['Buyer', 'cto'] })).toBe('match');
  });

  it('lets an exclusion win over met criteria, in its own field only', () => {
    const excluding = { countries: ['DE'], exclusions: { industries: ['Resellers'] } };
    const result = matchIcp(icp(excluding), { countries: ['DE'], industries: ['resellers'] });
    expect(result.outcome).toBe('no_match');
    expect(result.reasons[1]).toMatchObject({ field: 'industries', rule: 'exclusion', outcome: 'no_match', explanation: 'Excluded industry: resellers' });
    expect(outcome(excluding, { countries: ['DE'], industries: ['Water'], companyTypes: ['Resellers'] })).toBe('match');
  });

  it('is unknown while an exclusion cannot be checked', () => {
    const result = matchIcp(icp({ countries: ['DE'], exclusions: { industries: ['Resellers'] } }), { countries: ['DE'] });
    expect(result.outcome).toBe('unknown');
    expect(result.reasons[1]).toMatchObject({ outcome: 'unknown', explanation: 'No industry is recorded, so the exclusion cannot be checked' });
  });

  it('is unknown with no criteria, and never matches on exclusions alone', () => {
    expect(matchIcp(EMPTY_CRITERIA, { countries: ['DE'] })).toEqual({ outcome: 'unknown', reasons: [] });
    const only = { exclusions: { countries: ['FR'] } };
    expect(outcome(only, { countries: ['DE'] })).toBe('unknown');
    expect(outcome(only, { countries: ['FR'] })).toBe('no_match');
  });

  it('gives the same result for the same input and changes neither', () => {
    const stated = icp(criteria);
    const subject = { countries: ['DE'], industries: ['Water'] };
    const before = JSON.stringify([stated, subject]);
    expect(matchIcp(stated, subject)).toEqual(matchIcp(stated, subject));
    expect(JSON.stringify([stated, subject])).toBe(before);
  });
});

describe('company size', () => {
  it('reads headcounts and ranges, and nothing else', () => {
    expect(['120', '50-200', '50 – 200 employees', '1,000 to 5,000', '500+', '<10', '<=10', '>10', '>= 10'].map(sizeRange)).toEqual([
      [120, 120], [50, 200], [50, 200], [1000, 5000], [500, Infinity], [0, 9], [0, 10], [11, Infinity], [10, Infinity],
    ]);
    for (const value of ['SMB', '200-50', '1.000', '1,5', '€5M', '50-200+', '<0', 'about 50', '']) expect(sizeRange(value), value).toBeNull();
  });

  const sizes = (wanted: string[], found: string) => outcome({ companySizes: wanted }, { companySizes: [found] });
  it('matches what the stated ranges cover, and fails only what they do not touch', () => {
    for (const found of ['50', '120', '200', '60-100']) expect(sizes(['50-200'], found), found).toBe('match');
    for (const found of ['49', '201', '201-500', '500+', '<50']) expect(sizes(['50-200'], found), found).toBe('no_match');
    // Adjoining ranges cover what lies across them; a gap does not.
    expect(sizes(['51-200', '11-50'], '40-60')).toBe('match');
    expect(sizes(['11-50', '201-500'], '40-300')).toBe('unknown');
    expect(sizes(['500+'], '1,200')).toBe('match');
  });

  it('is unknown for a partial overlap or anything that cannot be compared', () => {
    for (const found of ['10-60', '150+', 'medium']) expect(sizes(['50-200'], found), found).toBe('unknown');
    expect(sizes(['SMB'], 'smb')).toBe('match');
    expect(sizes(['SMB'], '120')).toBe('unknown');
    expect(sizes(['SMB', '50-200'], '120')).toBe('match');
    expect(sizes(['SMB', '50-200'], '900')).toBe('unknown');
    expect(matchIcp(icp({ companySizes: ['50-200'] }), { companySizes: ['10-60'] }).reasons[0]!.explanation).toBe('The company size 10-60 cannot be compared with: 50-200');
  });

  it('applies exclusions by the same rule', () => {
    const excluding = { countries: ['DE'], exclusions: { companySizes: ['<10'] } };
    const at = (size: string) => outcome(excluding, { countries: ['DE'], companySizes: [size] });
    expect([at('5'), at('50'), at('5-20'), at('small')]).toEqual(['no_match', 'match', 'unknown', 'unknown']);
  });
});

describe('matchAnyIcp', () => {
  const de = { id: 'de', criteria: icp({ countries: ['DE'] }) };
  const fr = { id: 'fr', criteria: icp({ countries: ['FR'] }) };
  const water = { id: 'water', criteria: icp({ industries: ['Water'] }) };

  it('matches if any ICP does, and fails only if all do', () => {
    const subject = { countries: ['DE'] };
    expect(matchAnyIcp([fr, de], subject).outcome).toBe('match');
    expect(matchAnyIcp([fr], subject).outcome).toBe('no_match');
    expect(matchAnyIcp([fr, water], subject).outcome).toBe('unknown');
    expect(matchAnyIcp([], subject)).toEqual({ outcome: 'unknown', results: [] });
    expect(matchAnyIcp([fr, de], subject).results.map((result) => [result.id, result.outcome])).toEqual([['fr', 'no_match'], ['de', 'match']]);
  });
});
