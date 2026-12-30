/** SF-15: a source's own exclusion rules (CR-002 N05, N06). Deterministic; no model. */
import type { NormalizedSignal } from './signals.js';

export const EXCLUSION_FIELDS = ['keyword', 'country', 'language', 'type', 'domain'] as const;
export type ExclusionField = (typeof EXCLUSION_FIELDS)[number];
export interface ExclusionRule {
  field: ExclusionField;
  value: string;
}

const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

function excludes(rule: ExclusionRule, report: NormalizedSignal): boolean {
  switch (rule.field) {
    case 'keyword': {
      // Whole words only: "art" must not exclude "start".
      const word = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(fold(rule.value))}(?![\\p{L}\\p{N}])`, 'u');
      return [report.title, report.excerpt].some((text) => text !== null && word.test(fold(text)));
    }
    case 'domain': {
      const host = new URL(report.url).hostname.replace(/\.$/, '');
      return host === rule.value || host.endsWith(`.${rule.value}`);
    }
    // An unknown value is not the excluded one.
    default:
      return report[rule.field] === rule.value;
  }
}

/** The first rule that excludes the report, which names why; `null` if none does. */
export function excludedBy<T extends ExclusionRule>(report: NormalizedSignal, rules: readonly T[]): T | null {
  return rules.find((rule) => excludes(rule, report)) ?? null;
}
