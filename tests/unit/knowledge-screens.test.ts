import { describe, expect, it } from 'vitest';
import { ICP_FIELDS as SERVER_FIELDS, icpCriteriaSchema } from '../../packages/shared/src/icp.js';
import {
  ICP_FIELDS,
  additionKey,
  chosenChanges,
  criteriaFromForm,
  diffCriteria,
  emptyCriteria,
  fieldsFor,
  statements,
  summary,
  type Entry,
  type IcpProposal,
} from '../../apps/web/src/lib/knowledge.js';

describe('ICP form', () => {
  it('reads one value per line into what the API accepts', () => {
    const criteria = criteriaFromForm({ titles: 'Head of Sales, EMEA\r\n\r\n CTO ', countries: 'de\nAT', companySizes: '1,000-5,000', 'exclude.industries': 'Resellers' });
    expect(criteria.titles).toEqual(['Head of Sales, EMEA', 'CTO']);
    expect(criteria.countries).toEqual(['DE', 'AT']);
    expect(criteria.exclusions.industries).toEqual(['Resellers']);
    expect(icpCriteriaSchema.parse(criteria)).toEqual(criteria);
    expect(ICP_FIELDS).toEqual(SERVER_FIELDS);
  });

  it('summarises a version and shows what changed, exclusions apart', () => {
    const before = { ...emptyCriteria(), titles: ['CTO'] };
    const after = { ...emptyCriteria(), countries: ['DE'], exclusions: { ...emptyCriteria().exclusions, industries: ['Resellers'] } };
    expect(summary(after)).toEqual(['Countries: DE', 'Excluded industries: Resellers']);
    expect(diffCriteria(before, after)).toEqual([
      { change: 'removed', text: 'Roles and titles: CTO' },
      { change: 'added', text: 'Countries: DE' },
      { change: 'added', text: 'Excluded industries: Resellers' },
    ]);
  });
});

describe('a suggestion', () => {
  const proposal: IcpProposal = {
    id: 'p', status: 'succeeded', error: null, unusable: [],
    add: { titles: ['Buyer', 'CTO'], countries: ['DE'] },
    exclusions: ['Resellers', 'FR', 'Public sector'],
  };

  it('adds only what was ticked or given a field, and names the exclusions left out', () => {
    expect(chosenChanges(proposal, new Set(), {})).toEqual({ changes: {}, notAdded: ['Resellers', 'FR', 'Public sector'], any: false });
    expect(chosenChanges(proposal, new Set([additionKey('titles', 'Buyer')]), { Resellers: 'companyTypes', FR: 'countries', 'Public sector': '' })).toEqual({
      changes: { titles: ['Buyer'], exclusions: { companyTypes: ['Resellers'], countries: ['FR'] } },
      notAdded: ['Public sector'],
      any: true,
    });
  });

  it('offers countries only for a country code', () => {
    expect(fieldsFor('FR')).toContain('countries');
    expect(fieldsFor('France')).not.toContain('countries');
  });
});

describe('website statements', () => {
  it('offers only supported or inferred statements that are not saved yet', () => {
    const saved = { kind: 'summary', content: 'Acme makes pumps' } as Entry;
    const found = statements(
      {
        summary: { status: 'supported', value: 'Acme makes pumps' },
        offering: { status: 'inferred', value: 'Pumps' },
        targetMarket: { status: 'missing', value: null },
        valueProposition: { status: 'contradicted', value: 'Cheapest' },
      },
      [saved],
    );
    expect(found.map((statement) => [statement.field, statement.offered, statement.note, statement.value])).toEqual([
      ['summary', false, 'Already saved', 'Acme makes pumps'],
      ['offering', true, 'Inferred, not stated', 'Pumps'],
      ['targetMarket', false, 'Not found on the website', null],
      ['valueProposition', false, 'The website contradicts itself', null],
    ]);
  });
});
