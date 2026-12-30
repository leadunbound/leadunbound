/** SF-11: the documented ICP criteria (UI-SPECIFICATIONS, wizard 2). */
import { z } from 'zod';
import type { AiTaskOutput } from './ai-tasks.js';

export const ICP_FIELDS = ['titles', 'countries', 'industries', 'companyTypes', 'companySizes'] as const;
export type IcpField = (typeof ICP_FIELDS)[number];
export type IcpValues = Record<IcpField, string[]>;
/** Exclusions name the field they apply to. */
export type IcpCriteria = IcpValues & { exclusions: IcpValues };
export type IcpAdditions = Partial<IcpValues> & { exclusions?: Partial<IcpValues> };

const noValues = (): IcpValues => ({ titles: [], countries: [], industries: [], companyTypes: [], companySizes: [] });
export const EMPTY_CRITERIA: IcpCriteria = Object.freeze({ ...noValues(), exclusions: Object.freeze(noValues()) });
const MAX_VALUES = 50;
const MAX_VALUE_LENGTH = 100;

const same = (value: string) => value.toLowerCase();
/** The first spelling wins. */
const unique = (values: string[]) => [...new Map(values.reverse().map((entry) => [same(entry), entry])).values()].reverse();

const value = z
  .string()
  .transform((input) => Buffer.from(input, 'utf8').toString('utf8').normalize('NFC').trim())
  .pipe(z.string().min(1).max(MAX_VALUE_LENGTH).refine((input) => !input.includes('\u0000')));
const list = <T extends z.ZodType<string, string>>(item: T) => z.array(item).max(MAX_VALUES).transform(unique).default([]);
const shape = {
  titles: list(value),
  countries: list(z.string().regex(/^[A-Z]{2}$/)),
  industries: list(value),
  companyTypes: list(value),
  companySizes: list(value),
};
export const icpCriteriaSchema = z.strictObject({ ...shape, exclusions: z.strictObject(shape).prefault({}) });
/** A choice from a proposal: any field may be left out. */
export const icpAdditionsSchema = z.strictObject({ ...shape, exclusions: z.strictObject(shape).partial() }).partial();

/** The task has no company types, so none are ever proposed. */
const PROPOSED_FROM = { titles: 'roles', countries: 'regions', industries: 'industries', companySizes: 'companySizes' } as const;

/**
 * What a suggestion would add. It never removes. A region that is not a country code cannot be used.
 * The task does not say which field an exclusion belongs to, so whoever accepts it chooses one.
 */
export function suggestedAdditions(current: IcpCriteria, output: AiTaskOutput<'suggestICP'>): { add: Partial<IcpValues>; exclusions: string[]; unusable: string[] } {
  const add: Partial<IcpValues> = {};
  const unusable: string[] = [];
  const usable = (item: z.ZodType<string[]>, text: string, candidate = text) => {
    const parsed = item.safeParse([candidate]);
    if (parsed.success) return parsed.data[0]!;
    unusable.push(text);
    return null;
  };
  for (const [field, source] of Object.entries(PROPOSED_FROM) as Array<[keyof typeof PROPOSED_FROM, (typeof PROPOSED_FROM)[keyof typeof PROPOSED_FROM]]>) {
    const known = new Set(current[field].map(same));
    const found: string[] = [];
    for (const claim of output[source]) {
      if (claim.value === null) continue;
      const parsed = usable(shape[field], claim.value, field === 'countries' ? claim.value.trim().toUpperCase() : claim.value);
      if (parsed !== null && !known.has(same(parsed))) found.push(parsed);
    }
    const values = unique(found).slice(0, MAX_VALUES - current[field].length);
    if (values.length) add[field] = values;
  }
  const excluded = new Set(ICP_FIELDS.flatMap((field) => current.exclusions[field]).map(same));
  const exclusions: string[] = [];
  for (const claim of output.exclusions) {
    if (claim.value === null) continue;
    const parsed = usable(list(value), claim.value);
    if (parsed !== null && !excluded.has(same(parsed))) exclusions.push(parsed);
  }
  return { add, exclusions: unique(exclusions), unusable };
}

const merged = (current: IcpValues, add: Partial<IcpValues>) =>
  Object.fromEntries(ICP_FIELDS.map((field) => [field, unique([...current[field], ...(add[field] ?? [])])])) as IcpValues;

export function addToCriteria(current: IcpCriteria, add: IcpAdditions): IcpCriteria {
  return { ...merged(current, add), exclusions: merged(current.exclusions, add.exclusions ?? {}) };
}
