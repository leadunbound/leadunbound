/** Logic of /knowledge, kept apart from the screens so it can be tested. The server enforces every rule. */
export const ICP_FIELDS = ['titles', 'countries', 'industries', 'companyTypes', 'companySizes'] as const;
export type IcpField = (typeof ICP_FIELDS)[number];
export type IcpValues = Record<IcpField, string[]>;
export type IcpCriteria = IcpValues & { exclusions: IcpValues };

export const FIELD_LABELS: Record<IcpField, string> = {
  titles: 'Roles and titles',
  countries: 'Countries',
  industries: 'Industries',
  companyTypes: 'Company types',
  companySizes: 'Company sizes',
};

export const FIELD_HINTS: Partial<Record<IcpField, string>> = {
  countries: 'Two-letter codes, such as DE',
  companySizes: 'A headcount or range, such as 50-200, 500+ or <10. Other wording matches only identical text.',
};

const values = (make: (field: IcpField) => string[]) => Object.fromEntries(ICP_FIELDS.map((field) => [field, make(field)])) as IcpValues;

export const emptyCriteria = (): IcpCriteria => ({ ...values(() => []), exclusions: values(() => []) });

/** One value per line. Commas stay, as in "Sales, marketing" or "1,000-5,000". */
export const parseLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** The form names its boxes `titles`, …, and `exclude.titles`, …. Country codes are upper-cased. */
export function criteriaFromForm(form: Record<string, string>): IcpCriteria {
  const read = (prefix: string) =>
    values((field) => {
      const lines = parseLines(form[`${prefix}${field}`] ?? '');
      return field === 'countries' ? lines.map((line) => line.toUpperCase()) : lines;
    });
  return { ...read(''), exclusions: read('exclude.') };
}

/** The stated values, one line per field, for showing a version. */
export function summary(criteria: IcpCriteria): string[] {
  return [
    ...ICP_FIELDS.filter((field) => criteria[field].length).map((field) => `${FIELD_LABELS[field]}: ${criteria[field].join(', ')}`),
    ...ICP_FIELDS.filter((field) => criteria.exclusions[field].length).map((field) => `Excluded ${FIELD_LABELS[field].toLowerCase()}: ${criteria.exclusions[field].join(', ')}`),
  ];
}

/** What changed from one version to the next, as added and removed lines. */
export function diffCriteria(before: IcpCriteria, after: IcpCriteria): Array<{ change: 'added' | 'removed'; text: string }> {
  const changes: Array<{ change: 'added' | 'removed'; text: string }> = [];
  const compare = (label: string, old: string[], next: string[]) => {
    for (const value of next) if (!old.includes(value)) changes.push({ change: 'added', text: `${label}: ${value}` });
    for (const value of old) if (!next.includes(value)) changes.push({ change: 'removed', text: `${label}: ${value}` });
  };
  for (const field of ICP_FIELDS) compare(FIELD_LABELS[field], before[field], after[field]);
  for (const field of ICP_FIELDS) compare(`Excluded ${FIELD_LABELS[field].toLowerCase()}`, before.exclusions[field], after.exclusions[field]);
  return changes;
}

export interface IcpProposal {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
  add: Partial<IcpValues> | null;
  /** Suggested exclusions that name no field. */
  exclusions: string[];
  unusable: string[];
}

export interface Icp {
  id: string;
  name: string;
  version: number;
  criteria: IcpCriteria;
  updatedAt: string;
  proposal: IcpProposal | null;
}

export const isPending = (state: string | undefined): boolean => state === 'queued' || state === 'running';

/** A suggested exclusion can be a country only if it is a code. */
export const fieldsFor = (value: string): readonly IcpField[] => ICP_FIELDS.filter((field) => field !== 'countries' || /^[A-Z]{2}$/.test(value));

export const additionKey = (field: IcpField, value: string) => `${field}\n${value}`;

/**
 * What the person chose: ticked additions, and only the exclusions they gave a field. Every other
 * suggested exclusion is returned as not added, so the screen can say so.
 */
export function chosenChanges(proposal: IcpProposal, ticked: ReadonlySet<string>, placed: Readonly<Record<string, IcpField | ''>>) {
  const changes: Partial<IcpValues> & { exclusions?: Partial<IcpValues> } = {};
  for (const field of ICP_FIELDS) {
    const chosen = (proposal.add?.[field] ?? []).filter((value) => ticked.has(additionKey(field, value)));
    if (chosen.length) changes[field] = chosen;
  }
  const notAdded: string[] = [];
  for (const value of proposal.exclusions) {
    const field = placed[value];
    if (!field) notAdded.push(value);
    else ((changes.exclusions ??= {})[field] ??= []).push(value);
  }
  return { changes, notAdded, any: Object.keys(changes).length > 0 };
}

export const KNOWLEDGE_KINDS = ['summary', 'offering', 'target_market', 'value_proposition', 'context'] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];
export const KIND_LABELS: Record<KnowledgeKind, string> = {
  summary: 'Company summary',
  offering: 'Offer',
  target_market: 'Target market',
  value_proposition: 'Value proposition',
  context: 'Context',
};

export interface Entry {
  id: string;
  kind: KnowledgeKind;
  content: string;
  source: 'entered' | 'website';
  basis: string | null;
  sourceUrl: string | null;
  sourceDate: string;
}

export interface Profile {
  website: string | null;
  entries: Entry[];
  analysis: { fetchId: string; status: string; error: string | null; taskId: string | null } | null;
}

export const sourceText = (entry: Entry): string =>
  entry.source === 'website' ? `From the website, ${entry.basis === 'inferred' ? 'inferred' : 'stated there'}` : 'Entered by a person';

const PROPOSED = [
  ['summary', 'summary'],
  ['offering', 'offering'],
  ['targetMarket', 'target_market'],
  ['valueProposition', 'value_proposition'],
] as const;

export type AnalysisOutput = Partial<Record<(typeof PROPOSED)[number][0], { status: string; value: string | null }>>;

export interface Statement {
  field: (typeof PROPOSED)[number][0];
  label: string;
  value: string | null;
  note: string;
  /** Saved entries are not offered again, and nothing without support is offered at all. */
  offered: boolean;
}

export function statements(output: AnalysisOutput, entries: readonly Entry[]): Statement[] {
  return PROPOSED.map(([field, kind]) => {
    const claim = output[field];
    const value = claim?.value ?? null;
    const usable = value !== null && (claim?.status === 'supported' || claim?.status === 'inferred');
    const saved = usable && entries.some((entry) => entry.kind === kind && entry.content === value);
    const note = !usable
      ? claim?.status === 'contradicted' ? 'The website contradicts itself' : 'Not found on the website'
      : saved ? 'Already saved' : claim.status === 'inferred' ? 'Inferred, not stated' : 'Stated on the website';
    return { field, label: KIND_LABELS[kind], value: usable ? value : null, note, offered: usable && !saved };
  });
}

/** Why a website read or an AI task failed, or was refused, in plain words. */
export function problemText(code: string): string {
  const known: Record<string, string> = {
    no_route: 'No AI provider is set for this task. Choose one in the AI provider settings.',
    provider_disabled: 'The AI provider for this task is not enabled. Check the AI provider settings.',
    not_configured: 'The AI provider is not configured. Check the AI provider settings.',
    fetch_not_ready: 'The website text is no longer kept. Read the website again.',
    no_text: 'The website has no readable text.',
    fetching_off: 'Fetching websites is off on this server.',
  };
  return known[code] ?? `${code.replaceAll('_', ' ')}.`;
}

export type DismissReason = 'role' | 'industry' | 'location' | 'company_size' | 'other';

const REASON_FIELDS: Partial<Record<DismissReason, IcpField>> = { role: 'titles', industry: 'industries', location: 'countries', company_size: 'companySizes' };

/**
 * The ICP change a dismissal suggests: excluding what the person objected to. Only a linked company's country
 * is recorded, so only that can be filled in; anything else is for the person to say. `other` suggests nothing.
 */
export function exclusionFor(reason: DismissReason, company: { country: string | null }): { field: IcpField; value: string } | null {
  const field = REASON_FIELDS[reason];
  return field ? { field, value: field === 'countries' ? (company.country ?? '') : '' } : null;
}

/** The new criteria and the line that describes the difference; `null` when it would change nothing. */
export function withExclusion(criteria: IcpCriteria, field: IcpField, input: string): { criteria: IcpCriteria; diff: string } | null {
  const value = field === 'countries' ? input.trim().toUpperCase() : input.trim();
  if (!value || criteria.exclusions[field].some((held) => held.toLowerCase() === value.toLowerCase())) return null;
  return {
    criteria: { ...criteria, exclusions: { ...criteria.exclusions, [field]: [...criteria.exclusions[field], value] } },
    diff: `Add to excluded ${FIELD_LABELS[field].toLowerCase()}: ${value}`,
  };
}

export type IcpChoice = Pick<Icp, 'id' | 'name' | 'version' | 'criteria'>;
