/** CR-002 N07: labelled ICP fixtures, precision and false exclusions; near-misses never reach "priority". */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchIcp, scoreLead, type IcpCriteria, type IcpSubject } from '@osp/shared';

const { icp, cases } = JSON.parse(readFileSync(new URL('../fixtures/icp-leads.v1.json', import.meta.url), 'utf8')) as {
  icp: IcpCriteria;
  cases: Array<{ name: string; expected: 'match' | 'no_match' | 'unknown'; nearMiss: boolean; subject: IcpSubject }>;
};
const results = cases.map((one) => ({ ...one, ...matchIcp(icp, one.subject) }));
const NOW = new Date('2026-12-28T00:00:00Z');

describe('labelled ICP fixtures', () => {
  it('reports precision 1 and no false exclusion', () => {
    const matched = results.filter((one) => one.outcome === 'match');
    const precision = matched.filter((one) => one.expected === 'match').length / matched.length;
    const falseExclusions = results.filter((one) => one.expected === 'match' && one.outcome === 'no_match').map((one) => one.name);
    console.log(`ICP fixtures: ${cases.length} cases, precision ${precision}, false exclusions ${falseExclusions.length}`);
    expect({ precision, falseExclusions }).toEqual({ precision: 1, falseExclusions: [] });
    expect(results.map((one) => [one.name, one.outcome])).toEqual(cases.map((one) => [one.name, one.expected]));
  });

  it('names the rule behind every exclusion (N06)', () => {
    for (const one of results.filter((result) => result.outcome === 'no_match')) {
      expect(one.reasons.filter((reason) => reason.outcome === 'no_match').map((reason) => reason.explanation), one.name).not.toEqual([]);
    }
  });

  it('keeps every near-miss out of priority, even with the best signal and complete records', () => {
    for (const one of results.filter((result) => result.nearMiss)) {
      const score = scoreLead({ fit: one.outcome, signals: [{ type: 'public_tender', datedAt: NOW }], recorded: { jobTitle: true, company: true, country: true, email: true } }, NOW);
      expect(score.band, one.name).not.toBe('priority');
    }
  });
});
