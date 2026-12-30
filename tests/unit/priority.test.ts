import { describe, expect, it } from 'vitest';
import { prioritize } from '@osp/shared';

const NOW = new Date('2026-12-26T12:00:00Z');
const day = (date: string) => new Date(`${date}T00:00:00Z`);
type Input = Parameters<typeof prioritize>[0][number];
const signal = (id: string, more: Partial<Input> = {}): Input => ({ id, type: 'hiring', eventAt: null, retrievedAt: day('2026-12-24'), icp: null, ...more });
const order = (signals: Input[]) => prioritize(signals, NOW).map((entry) => entry.id);

describe('signal priority', () => {
  it('ranks an ICP match, then unknown, then no match, before anything else', () => {
    const signals = [
      signal('no', { icp: 'no_match', type: 'public_tender' }),
      signal('unknown', { retrievedAt: day('2026-10-01') }),
      signal('yes', { icp: 'match', type: 'product_announcement', retrievedAt: day('2026-01-01') }),
    ];
    expect(order(signals)).toEqual(['yes', 'unknown', 'no']);
  });

  it('ranks age band before type: 7 days or less, 8 to 30, older', () => {
    const signals = [
      signal('old-tender', { type: 'public_tender', retrievedAt: day('2026-11-25') }),
      signal('day-30', { type: 'public_tender', retrievedAt: day('2026-11-26') }),
      signal('day-8', { type: 'product_announcement', retrievedAt: day('2026-12-18') }),
      signal('day-7', { type: 'product_announcement', retrievedAt: day('2026-12-19') }),
    ];
    // Within a band type decides: the tender 30 days old comes before the announcement 8 days old.
    expect(order(signals)).toEqual(['day-7', 'day-30', 'day-8', 'old-tender']);
  });

  it('ranks the type groups, with an unknown type among the change events', () => {
    const types = ['product_announcement', 'hiring', 'expansion', 'funding', 'new_company', 'technology_adoption', null, 'buying_intent', 'public_tender'];
    const signals = types.map((type, index) => signal(`${index}-${type}`, { type, retrievedAt: day(type === null ? '2026-12-25' : '2026-12-24') }));
    const result = order(signals);
    expect(result.slice(0, 2)).toEqual(['7-buying_intent', '8-public_tender']);
    expect(result.at(-1)).toBe('0-product_announcement');
    // The newest of the middle group is the unknown one: it is not ranked below the others.
    expect(result[2]).toBe('6-null');
    expect(order([signal('a', { type: 'gossip' }), signal('b', { type: 'product_announcement' })])).toEqual(['a', 'b']);
  });

  it('then takes the newest, by event date if stated and never later than retrieval', () => {
    const signals = [
      signal('retrieved', { retrievedAt: day('2026-12-22') }),
      signal('event', { eventAt: day('2026-12-23') }),
      signal('future-event', { eventAt: day('2027-03-01'), retrievedAt: day('2026-12-21') }),
    ];
    expect(order(signals)).toEqual(['event', 'retrieved', 'future-event']);
  });

  it('gives the same order for any input order, by identifier when all else is equal', () => {
    const signals = [signal('c'), signal('a'), signal('b')];
    expect(order(signals)).toEqual(['a', 'b', 'c']);
    expect(order([...signals].reverse())).toEqual(['a', 'b', 'c']);
    expect(signals.map((entry) => entry.id)).toEqual(['c', 'a', 'b']);
  });

  it('lists its reasons, and has no score or eligibility', () => {
    const [first, second, third] = prioritize(
      [
        signal('t', { type: 'public_tender', eventAt: day('2026-12-23'), icp: 'match' }),
        signal('u', { type: null, retrievedAt: day('2026-12-10') }),
        signal('p', { type: 'product_announcement', retrievedAt: day('2026-10-01'), icp: 'no_match' }),
      ],
      NOW,
    );
    expect(first).toEqual({ id: 't', reasons: ['ICP: match', 'Within 7 days (event date)', 'Type: public tender, direct buying intent'] });
    expect(second).toEqual({ id: 'u', reasons: ['ICP: unknown', '8 to 30 days old (retrieval date)', 'Type: unknown, ranked with change events'] });
    expect(third).toEqual({ id: 'p', reasons: ['ICP: no match', 'Older than 30 days (retrieval date)', 'Type: product announcement'] });
  });

  it('accepts an empty list', () => {
    expect(prioritize([], NOW)).toEqual([]);
  });
});
