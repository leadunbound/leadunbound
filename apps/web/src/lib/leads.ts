/** Logic of /leads, kept apart from the screens so it can be tested. The API enforces every rule. */

export interface Contact {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  companyId: string | null;
  country: string | null;
  countrySource: string | null;
  language: string | null;
  languageSource: string | null;
  verification: string;
  firstOrigin: string;
  collectedAt: string;
  retentionUntil: string;
  /** Sent to Owners and Admins only. */
  eligibility?: string;
  score?: Score | null;
}

export interface Score {
  total: number;
  band: 'priority' | 'review' | 'low';
  components: Array<{ name: string; weight: number; value: number | null; reason: string }>;
  unknown: string[];
}

export interface IcpOutcome {
  outcome: 'match' | 'no_match' | 'unknown';
  /** One for each ICP of the workspace. */
  results: Array<{ id: string; reasons: Array<{ explanation: string }> }>;
}

export const scoreText = (score?: Score | null) => (score ? `${score.total} (${score.band})` : 'Not scored');

export interface ContactDetail extends Contact {
  processing: Array<{ basis: string; origin: string; sourceId: string | null; collectedAt: string; recordedAt: string }>;
  lists: Array<{ id: string; name: string }>;
  review: LeadReview | null;
  icp?: IcpOutcome | null;
}

export interface LeadReview {
  state: string;
  reason: string | null;
  decidedAt: string;
}

export interface Company {
  id: string;
  name: string;
  domain: string | null;
  country: string | null;
  countrySource: string | null;
  language: string | null;
  languageSource: string | null;
  firstOrigin: string;
  createdAt: string;
  lastActivityAt: string;
}

export interface CompanyDetail extends Company {
  sources: Array<{ origin: string; recordedAt: string }>;
  signals: Array<{ id: string; title: string; url: string; matchMethod: string; identity: string }>;
}

export const words = (value: string) => value.replaceAll('_', ' ');

export const personName = (contact: Pick<Contact, 'firstName' | 'lastName' | 'email'>): string =>
  [contact.firstName, contact.lastName].filter(Boolean).join(' ') || contact.email || 'Name unknown';

const ELIGIBILITY: Record<string, string> = {
  eligible: 'Eligible under the recorded permission',
  ineligible: 'Not eligible: no permission to contact',
  suppressed: 'Suppressed: on the blocklist',
};
/** Anything else, also nothing shown to this role, reads as unknown, which denies (ELIGIBILITY.md). */
export const eligibilityText = (result?: string | null): string => ELIGIBILITY[result ?? ''] ?? 'Unknown: no permission to contact';

const REASONS: Record<string, string> = {
  on_blocklist: 'The address or company domain is on the blocklist.',
  blocklist_unavailable: 'The blocklist cannot be checked.',
  permission_withdrawn: 'The permission was withdrawn.',
  no_address: 'No email address is recorded.',
  no_jurisdiction: 'No country is recorded for this contact.',
  no_policy: 'There is no policy for this country.',
  policy_not_reviewed: 'The policy has no recorded legal review.',
  no_permission: 'No permission is recorded.',
  address_changed: 'The address changed after the permission was recorded.',
  permission_under_another_policy: 'The permission was recorded under an earlier or another policy.',
  basis_not_permitted: 'The policy does not permit this basis.',
  permission_expired: 'The permission has expired.',
  consent_evidence_missing: 'There is no evidence of consent.',
  permission_current: 'A current permission under a reviewed policy. Nothing is sent.',
};
export const reasonText = (reason: string) => REASONS[reason] ?? words(reason);
export const LEAD_REASONS = ['role', 'industry', 'location', 'company_size', 'other'] as const;

export const BASES = ['consent', 'contract', 'legal_obligation', 'vital_interests', 'public_task', 'legitimate_interests'] as const;

export function filterContacts(contacts: readonly Contact[], companies: ReadonlyMap<string, string>, filter: { q: string; verification: string }): Contact[] {
  const q = filter.q.trim().toLowerCase();
  return contacts.filter(
    (contact) =>
      (!filter.verification || contact.verification === filter.verification) &&
      (!q ||
        [contact.firstName, contact.lastName, contact.email, contact.jobTitle, contact.companyId ? companies.get(contact.companyId) : null].some((value) =>
          value?.toLowerCase().includes(q),
        )),
  );
}

export function addresses(contacts: readonly Contact[]): { emails: string[]; without: number } {
  const emails = contacts.flatMap((contact) => contact.email ?? []);
  return { emails, without: contacts.length - emails.length };
}

export const CONTACT_FIELDS = ['email', 'firstName', 'lastName', 'jobTitle', 'company', 'companyDomain', 'country', 'language'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export const FIELD_NAMES: Record<ContactField, string> = {
  email: 'Email address',
  firstName: 'First name',
  lastName: 'Last name',
  jobTitle: 'Job title',
  company: 'Company name',
  companyDomain: 'Company website domain',
  country: 'Country code',
  language: 'Language code',
};

export type Delimiter = ',' | ';' | '\t';

/**
 * The header line of a CSV file, to offer its columns for mapping. It reads as the server's parser does; the
 * server's dry run is what decides.
 */
export function csvHeaders(bytes: Uint8Array): { headers: string[]; delimiter: Delimiter } {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding).decode(bytes.subarray(0, 64 * 1024));
  const counts: Record<Delimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char in counts) counts[char as Delimiter]++;
  }
  const delimiter = (Object.keys(counts) as Delimiter[]).reduce((best, next) => (counts[next] > counts[best] ? next : best), ',' as Delimiter);
  const headers: string[] = [];
  let cell = '';
  quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      headers.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') break;
    else cell += char;
  }
  headers.push(cell);
  return { headers: headers.map((header) => header.trim()), delimiter };
}

const plain = (value: string) => value.toLowerCase().replace(/[\s_-]/g, '');

/** A column is proposed only when its header is the field's name; anything else the person chooses. */
export function guessMapping(headers: readonly string[]): Partial<Record<ContactField, string>> {
  return Object.fromEntries(
    CONTACT_FIELDS.flatMap((field) => {
      const header = headers.find((one) => plain(one) === plain(field) || (field === 'email' && plain(one) === 'emailaddress'));
      return header ? [[field, header]] : [];
    }),
  );
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

export interface Report {
  digest: string;
  summary: { total: number; create: number; existing: number; blocked: number; rejected: number };
  rows: Array<{
    line: number;
    outcome: 'create' | 'existing' | 'blocked' | 'rejected';
    problems: Array<{ field: string | null; problem: string }>;
    contact: Record<ContactField, string | null>;
    company: 'link' | 'new' | 'not_linked' | null;
  }>;
}
