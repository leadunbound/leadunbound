import { describe, expect, it } from 'vitest';
import { excludedBy, type ExclusionRule, type NormalizedSignal } from '@osp/shared';

const report: NormalizedSignal = {
  sourceId: 's', externalId: null, type: 'public_tender', title: 'Start of works at the Müller plant', url: 'https://news.sub.example.test/x',
  excerpt: 'Synthetic: school furniture.', eventDate: null, country: 'DE', language: null,
};
const excluded = (field: ExclusionRule['field'], value: string) => excludedBy(report, [{ field, value }]) !== null;

describe('source exclusion rules', () => {
  it('match whole words of the title or excerpt, in any case and Unicode form', () => {
    expect(excluded('keyword', 'MÜLLER')).toBe(true);
    expect(excluded('keyword', 'mu\u0308ller plant')).toBe(true);
    expect(excluded('keyword', 'school  furniture')).toBe(true);
    for (const part of ['art', 'Mül', 'furnitures', '.*']) expect(excluded('keyword', part), part).toBe(false);
  });

  it('match a domain and its subdomains only', () => {
    expect(excluded('domain', 'example.test')).toBe(true);
    expect(excluded('domain', 'news.sub.example.test')).toBe(true);
    expect(excluded('domain', 'ample.test')).toBe(false);
  });

  it('match a recorded value, and never an unknown one', () => {
    expect([excluded('country', 'DE'), excluded('country', 'AT'), excluded('type', 'public_tender'), excluded('language', 'de')]).toEqual([true, false, true, false]);
  });

  it('name the first rule that applies', () => {
    const rules: ExclusionRule[] = [{ field: 'country', value: 'AT' }, { field: 'keyword', value: 'works' }, { field: 'country', value: 'DE' }];
    expect(excludedBy(report, rules)).toBe(rules[1]);
  });
});
