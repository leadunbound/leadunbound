import { describe, expect, it } from 'vitest';
import { SIGNAL_TYPES as SERVER_TYPES } from '../../packages/shared/src/signals.js';
import { emptyCriteria, exclusionFor, withExclusion } from '../../apps/web/src/lib/knowledge.js';
import { DISMISS_REASONS, NO_FILTERS, SIGNAL_TYPES, isFiltered, queryOf, correctionOf, originalValues, typeText } from '../../apps/web/src/lib/signals.js';

describe('feed query', () => {
  it('sends only what is set, with codes in the accepted case', () => {
    expect(queryOf(NO_FILTERS)).toBe('sort=priority');
    expect(queryOf({ ...NO_FILTERS, country: 'de', language: 'DE', q: '  pumps & valves ', state: 'saved' }, 'abc')).toBe(
      'sort=priority&state=saved&country=DE&language=de&q=pumps+%26+valves&cursor=abc',
    );
    expect(queryOf({ ...NO_FILTERS, country: 'Unknown' })).toBe('sort=priority&country=unknown');
  });
  it('does not call a sort order or a chosen ICP a filter', () => {
    expect(isFiltered({ ...NO_FILTERS, sort: 'recency', icpId: 'x' })).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, icpMatch: 'unknown' })).toBe(true);
  });
  it('offers the types the server knows', () => {
    expect(SIGNAL_TYPES).toEqual(SERVER_TYPES);
  });
});

describe('an ICP change from a dismissal', () => {
  it('fills in only what the signal records', () => {
    expect(exclusionFor('location', { country: 'FR' })).toEqual({ field: 'countries', value: 'FR' });
    expect(exclusionFor('location', { country: null })).toEqual({ field: 'countries', value: '' });
    expect(exclusionFor('industry', { country: 'FR' })).toEqual({ field: 'industries', value: '' });
    expect(exclusionFor('role', { country: 'FR' })).toEqual({ field: 'titles', value: '' });
    expect(exclusionFor('company_size', { country: 'FR' })).toEqual({ field: 'companySizes', value: '' });
    expect(DISMISS_REASONS.filter((reason) => exclusionFor(reason, { country: 'FR' }) === null)).toEqual(['other']);
  });
  it('is a difference that adds one exclusion and changes nothing else', () => {
    const criteria = { ...emptyCriteria(), countries: ['DE'] };
    const change = withExclusion(criteria, 'countries', ' fr ');
    expect(change).toEqual({ diff: 'Add to excluded countries: FR', criteria: { ...criteria, exclusions: { ...criteria.exclusions, countries: ['FR'] } } });
    expect(criteria.exclusions.countries).toEqual([]);
    expect(withExclusion(change!.criteria, 'countries', 'FR')).toBeNull();
    expect(withExclusion(criteria, 'industries', '  ')).toBeNull();
  });
});

describe('correcting a record', () => {
  it('sends codes in their case and empty fields as unknown', () => {
    expect(correctionOf({ name: ' Synthetic ', domain: '', country: 'de', language: 'DE' })).toEqual({ name: 'Synthetic', domain: null, country: 'DE', language: 'de' });
  });

  it('names what was recorded before, for the values that now differ', () => {
    const signal = { type: 'expansion', country: 'AT', language: 'de' };
    expect(originalValues({ ...signal, reported: null })).toEqual([]);
    expect(originalValues({ ...signal, reported: { type: 'new_company', country: null, language: 'de' } })).toEqual(['type new company', 'event country unknown']);
  });
});

describe('a signal’s type', () => {
  it('says when wording rules found it, and that no AI classified it', () => {
    expect(typeText({ type: 'hiring', typeBasis: 'rule', aiClassification: 'skipped' })).toBe('Hiring (found by wording rules, not stated by a source; AI classification skipped)');
    expect(typeText({ type: null, typeBasis: null, aiClassification: 'skipped' })).toBe('Type unknown (AI classification skipped)');
    expect(typeText({ type: 'public_tender', typeBasis: 'stated', aiClassification: 'skipped' })).toBe('Public tender');
  });
});
