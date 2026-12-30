/** Logic of the source and privacy settings screens, kept apart so it can be tested. The API enforces every rule. */

export const SOURCE_KINDS = ['manual', 'website', 'rss', 'ted', 'webhook'] as const;

/** An outside source needs a recorded terms review before it can be switched on. */
export const isExternal = (kind: string) => kind !== 'manual' && kind !== 'webhook';
export const canFetch = (kind: string) => kind === 'rss' || kind === 'ted';

export interface LastRun {
  status: string;
  error: string | null;
  at: string;
}

export interface RegisteredSource {
  id: string;
  name: string;
  kind: string;
  blockedReason: string | null;
  url: string | null;
  enabled: boolean | null;
  review: { reviewedOn: string; termsUrl: string; notes: string | null } | null;
  lastRun: LastRun | null;
}

export interface Rule {
  id: string;
  field: string;
  value: string;
  excludedCount: number;
}

export interface Coverage {
  country: string | null;
  records: number;
  unknown: { type: number; eventDate: number; language: number };
}

const share = (part: number, whole: number) => `${part} (${Math.round((part / whole) * 100)}%)`;

/** CR-002 N14: each country's records, as a share of the source, and the unknown share of each field within it. */
export function coverageRows(coverage: Coverage[]) {
  const total = coverage.reduce((sum, group) => sum + group.records, 0);
  return coverage.map(({ country, records, unknown }) => ({
    country: country ?? 'Unknown',
    records: share(records, total),
    type: share(unknown.type, records),
    eventDate: share(unknown.eventDate, records),
    language: share(unknown.language, records),
  }));
}

export const EXCLUSION_FIELDS: Record<string, string> = {
  keyword: 'Title or excerpt contains',
  country: 'Country code, such as DE',
  language: 'Language code, such as de',
  type: 'Signal type, such as tender',
  domain: 'Website domain, such as example.com',
};

export function lastRunText(run: LastRun | null): string {
  if (!run) return 'Never fetched';
  const status = run.status.charAt(0).toUpperCase() + run.status.slice(1);
  return `${status} on ${new Date(run.at).toLocaleString()}${run.error ? `: ${run.error.replaceAll('_', ' ')}` : ''}`;
}

export const addressOfWebhook = (origin: string, path: string) => new URL(path, origin).href;

/** The approved periods are also the maximums; the API and the database enforce them. */
export const RETENTION_FIELDS = [
  { name: 'excerptDays', label: 'Source excerpts (days)', max: 90 },
  { name: 'signalDays', label: 'Signals not saved (days)', max: 180 },
  { name: 'keptSignalMonths', label: 'Saved or converted signals (months)', max: 24 },
  { name: 'companyMonths', label: 'Unused companies (months)', max: 24 },
  { name: 'contactMonths', label: 'Contacts (months)', max: 12 },
  { name: 'processingRecordMonths', label: 'Processing records after a contact is deleted (months)', max: 36 },
] as const;

export type Retention = Record<(typeof RETENTION_FIELDS)[number]['name'], number>;

/** Only what changed is sent; a shortened period deletes older data and has to be confirmed. */
export function retentionChange(current: Retention, form: Record<string, string>) {
  const changed = RETENTION_FIELDS.filter(({ name }) => Number(form[name]) !== current[name]);
  return {
    values: Object.fromEntries(changed.map(({ name }) => [name, Number(form[name])])) as Partial<Retention>,
    shortened: changed.filter(({ name }) => Number(form[name]) < current[name]),
  };
}
