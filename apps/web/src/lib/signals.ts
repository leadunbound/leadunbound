/** Logic of /signals, kept apart from the screens so it can be tested. The server enforces every rule. */
export const SIGNAL_TYPES = ['hiring', 'expansion', 'funding', 'new_company', 'product_announcement', 'public_tender', 'buying_intent', 'technology_adoption'] as const;
export const words = (value: string) => value.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

export type Outcome = 'match' | 'no_match' | 'unknown';
export const OUTCOME_LABELS: Record<Outcome, string> = { match: 'ICP match', no_match: 'No ICP match', unknown: 'ICP unknown' };
export const OUTCOME_TONES = { match: 'success', no_match: 'warning', unknown: 'neutral' } as const;

export interface Signal {
  id: string;
  type: string | null;
  typeBasis: 'stated' | 'rule' | null;
  aiClassification: 'skipped';
  title: string;
  url: string;
  eventDate: string | null;
  retrievedAt: string;
  excerpt: string | null;
  country: string | null;
  countrySource: string | null;
  language: string | null;
  languageSource: string | null;
  /** What the record held before its first correction; a field not corrected is absent. */
  reported: Partial<Record<'type' | 'country' | 'language', string | null>> | null;
  firstOrigin: string;
  state: 'new' | 'saved' | 'dismissed';
  dismissReason: DismissReason | null;
  expiresAt: string;
  sources: Array<{ sourceId: string; sourceName: string; origin: string; url: string; retrievedAt: string }>;
  companies: Array<{
    id: string;
    name: string;
    domain: string | null;
    country: string | null;
    countrySource: string | null;
    language: string | null;
    languageSource: string | null;
    matchMethod: string;
    identity: 'confirmed' | 'unconfirmed';
  }>;
  icp: {
    outcome: Outcome;
    results: Array<{ id: string; name: string; outcome: Outcome; reasons: Array<{ field: string; rule: 'required' | 'exclusion'; outcome: Outcome; explanation: string }> }>;
  };
  priority: { reasons: string[] } | null;
}

export interface Filters {
  sort: 'priority' | 'recency';
  icpId: string;
  icpMatch: '' | Outcome;
  state: '' | 'new' | 'saved' | 'dismissed' | 'converted';
  type: string;
  sourceId: string;
  country: string;
  language: string;
  from: string;
  to: string;
  q: string;
}

export const NO_FILTERS: Filters = { sort: 'priority', icpId: '', icpMatch: '', state: '', type: '', sourceId: '', country: '', language: '', from: '', to: '', q: '' };

/** Sort order and the chosen ICP change how items are read, not which are asked for. */
export const isFiltered = (filters: Filters) => (Object.keys(NO_FILTERS) as (keyof Filters)[]).some((name) => !['sort', 'icpId'].includes(name) && filters[name] !== '');

/** Country and language accept a code or the word `unknown`, in either case. */
export function queryOf(filters: Filters, cursor?: string): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    const text = value.trim();
    if (!text) continue;
    if (name === 'country') query.set(name, text.toLowerCase() === 'unknown' ? 'unknown' : text.toUpperCase());
    else if (name === 'language') query.set(name, text.toLowerCase());
    else query.set(name, text);
  }
  if (cursor) query.set('cursor', cursor);
  return query.toString();
}

export const DISMISS_REASONS = ['role', 'industry', 'location', 'company_size', 'other'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

/** What a triage action changes. Its answer carries no ICP result or priority, so those stay as they were. */
export const triage = ({ state, dismissReason, expiresAt }: Signal) => ({ state, dismissReason, expiresAt });

/** A correction form as the API takes it: an empty field means unknown. */
export function correctionOf(data: Record<string, string>): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(data).map(([name, value]) => {
      const text = value.trim();
      return [name, !text ? null : name === 'country' ? text.toUpperCase() : name === 'language' ? text.toLowerCase() : text];
    }),
  );
}

/** What a corrected record held before, for each value that now differs. */
export function originalValues(signal: Pick<Signal, 'reported' | 'type' | 'country' | 'language'>): string[] {
  const reported = signal.reported ?? {};
  return (['type', 'country', 'language'] as const).flatMap((field) => {
    const before = reported[field];
    if (before === undefined || before === signal[field]) return [];
    const label = field === 'country' ? 'event country' : field;
    return [`${label} ${before === null ? 'unknown' : field === 'type' ? words(before).toLowerCase() : before}`];
  });
}

/** A guess is never shown as what a source said (CR-003 A). */
export function typeText({ type, typeBasis }: Pick<Signal, 'type' | 'typeBasis' | 'aiClassification'>): string {
  if (!type) return 'Type unknown (AI classification skipped)';
  return typeBasis === 'rule' ? `${words(type)} (found by wording rules, not stated by a source; AI classification skipped)` : words(type);
}
