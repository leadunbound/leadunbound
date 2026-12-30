import { describe, expect, it } from 'vitest';
import { EMPTY_CRITERIA, addToCriteria, icpCriteriaSchema, suggestedAdditions } from '../../packages/shared/src/icp.js';

const claim = (value: string | null, status = 'supported') => ({ status: status as 'supported', value, evidenceIds: [] });

describe('ICP criteria', () => {
  it('trims, drops repeats regardless of case, and fills what is absent', () => {
    expect(icpCriteriaSchema.parse({ titles: [' CTO ', 'cto', 'Buyer'], countries: ['DE'] })).toEqual({ ...EMPTY_CRITERIA, titles: ['CTO', 'Buyer'], countries: ['DE'] });
  });
  it('refuses unknown fields, bad country codes, empty or oversize values and long lists', () => {
    for (const input of [{ score: 1 }, { exclusions: ['Resellers'] }, { exclusions: { score: ['x'] } }, { exclusions: { countries: ['deu'] } }, { countries: ['deu'] }, { titles: [''] }, { titles: ['a\u0000'] }, { titles: ['x'.repeat(101)] }, { titles: Array.from({ length: 51 }, (_, i) => `t${i}`) }]) {
      expect(icpCriteriaSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });
});

describe('suggestedAdditions', () => {
  const output = {
    industries: [claim('Water'), claim('water', 'inferred'), claim(null, 'missing')],
    companySizes: [claim('50-200')],
    regions: [claim('de'), claim('Europe'), claim('FR')],
    roles: [claim('Head of Operations')],
    exclusions: [claim('Resellers'), claim('resellers'), claim('Public sector'), claim('x'.repeat(101))],
  };
  it('proposes only values the ICP does not have, and says what it cannot use', () => {
    const current = { ...EMPTY_CRITERIA, countries: ['FR'], industries: ['WATER'], exclusions: { ...EMPTY_CRITERIA.exclusions, industries: ['public SECTOR'] } };
    expect(suggestedAdditions(current, output)).toEqual({
      add: { titles: ['Head of Operations'], countries: ['DE'], companySizes: ['50-200'] },
      exclusions: ['Resellers'],
      unusable: ['Europe', 'x'.repeat(101)],
    });
  });
  it('adds to the criteria and never removes', () => {
    const current = { ...EMPTY_CRITERIA, titles: ['CTO'] };
    expect(addToCriteria(current, { titles: ['COO'], exclusions: { industries: ['Resellers'] } })).toEqual({
      ...EMPTY_CRITERIA,
      titles: ['CTO', 'COO'],
      exclusions: { ...EMPTY_CRITERIA.exclusions, industries: ['Resellers'] },
    });
  });
});
