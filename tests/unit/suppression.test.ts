import { describe, expect, it } from 'vitest';
import { domainAndParents, normalizeAddress, normalizeDomain, suppressionHash } from '../../packages/shared/src/suppression.js';

describe('blocklist spelling', () => {
  it('folds spellings of one address together', () => {
    const forms = ['Straße@Example.TEST', 'STRASSE@example.test', 'ｓｔｒａｓｓｅ@example.test.'];
    expect(new Set(forms.map(normalizeAddress))).toEqual(new Set(['strasse@example.test']));
  });

  it('refuses what hides or changes meaning', () => {
    for (const bad of ['', '@example.test', 'a b@example.test', 'a\u200b@example.test', 'a@exa\u00adm\u200bple.test', 'a@example', 'a@example.test/path', 'a@ex%41mple.test']) {
      expect(normalizeAddress(bad), JSON.stringify(bad)).toBe(null);
    }
    expect(normalizeDomain('example.test:80')).toBe(null);
  });

  it('covers a domain with its parents, and keys the hash by workspace', () => {
    expect(domainAndParents('a.b.example.test')).toEqual(['a.b.example.test', 'b.example.test', 'example.test']);
    const key = 'test-only-suppression-key-000000000';
    expect(suppressionHash(key, 'one', 'email', 'x@example.test')).not.toBe(suppressionHash(key, 'two', 'email', 'x@example.test'));
  });
});
