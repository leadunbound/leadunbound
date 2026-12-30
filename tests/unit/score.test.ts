import { describe, expect, it } from 'vitest';
import { scoreLead, type ScoreFacts } from '@osp/shared';

const NOW = new Date('2026-12-28T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const facts = (over: Partial<ScoreFacts> = {}): ScoreFacts => ({
  fit: 'match',
  signals: [{ type: 'public_tender', datedAt: daysAgo(1) }],
  recorded: { jobTitle: true, company: true, country: true, email: true },
  ...over,
});
const score = (over: Partial<ScoreFacts> = {}) => scoreLead(facts(over), NOW);
const values = (over: Partial<ScoreFacts> = {}) => Object.fromEntries(score(over).components.map((one) => [one.name, one.value]));

describe('scoreLead (ADR-007)', () => {
  it('is 100 and priority with every input at its best', () => {
    expect(score()).toMatchObject({ total: 100, band: 'priority', unknown: [] });
  });

  it('states each weight in percentage points, which the screens show as they are', () => {
    expect(score().components.map((one) => [one.name, one.weight])).toEqual([['fit', 45], ['intent', 30], ['recency', 15], ['data_quality', 10]]);
  });

  it('takes the approved values for each component', () => {
    expect(values()).toEqual({ fit: 100, intent: 100, recency: 100, data_quality: 100 });
    expect(values({ fit: 'no_match', signals: [{ type: 'hiring', datedAt: daysAgo(8) }] })).toEqual({ fit: 0, intent: 60, recency: 60, data_quality: 100 });
    expect(values({ signals: [{ type: 'product_announcement', datedAt: daysAgo(31) }] })).toMatchObject({ intent: 30, recency: 20 });
    expect(values({ recorded: { jobTitle: true, company: false, country: false, email: false } }).data_quality).toBe(25);
  });

  it('takes the strongest intent and the newest date, by whole UTC days', () => {
    const signals = [{ type: 'product_announcement', datedAt: daysAgo(2) }, { type: 'buying_intent', datedAt: daysAgo(40) }];
    expect(values({ signals })).toMatchObject({ intent: 100, recency: 100 });
    expect(values({ signals: [{ type: 'hiring', datedAt: daysAgo(7) }] }).recency).toBe(100);
    expect(values({ signals: [{ type: 'hiring', datedAt: daysAgo(30) }] }).recency).toBe(60);
  });

  it('counts an unknown input as 0, names it and never calls the lead priority', () => {
    expect(score({ fit: 'unknown' })).toMatchObject({ total: 55, band: 'low', unknown: ['fit'] });
    expect(score({ signals: [] })).toMatchObject({ total: 55, unknown: ['intent', 'recency'] });
    // 45 + 0 + 15 + 10 would be 70; an unknown type leaves intent unknown.
    expect(score({ signals: [{ type: null, datedAt: daysAgo(1) }] })).toMatchObject({ total: 70, band: 'review', unknown: ['intent'] });
    expect(score({ fit: 'unknown' }).components[0]!.value).toBeNull();
  });

  it('rounds half up and applies the thresholds', () => {
    // 45 + 18 + 9 + 7.5 = 79.5
    const half = score({ signals: [{ type: 'hiring', datedAt: daysAgo(10) }], recorded: { jobTitle: true, company: true, country: true, email: false } });
    expect(half).toMatchObject({ total: 80, band: 'priority' });
    expect(score({ fit: 'no_match' })).toMatchObject({ total: 55, band: 'low' });
  });

  it('says why each component has its value', () => {
    expect(score({ fit: 'unknown', signals: [] }).components.map((one) => one.reason)).toEqual([
      'ICP fit is unknown',
      'No signal of a known type',
      'No dated signal',
      'Recorded: job title, company, company country, email address',
    ]);
  });
});
