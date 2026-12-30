import { z } from 'zod';

export const AI_TASKS = Object.freeze([
  'analyzeBusiness',
  'suggestICP',
  'classifySignal',
  'qualifyLead',
  'generateMessage',
  'classifyReply',
  'draftReply',
  'syntheticTest',
] as const);
export type AiTask = (typeof AI_TASKS)[number];

const MAX_DEPTH = 4;
const MAX_ENTRIES = 50;

function copyPlainData(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth === 0) throw new TypeError('not plain data');
  const array = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError('not plain data');
  const length: unknown = array ? Object.getOwnPropertyDescriptor(value, 'length')?.value : 0;
  if (typeof length !== 'number' || length > MAX_ENTRIES) throw new TypeError('not plain data');
  const keys = Reflect.ownKeys(value).filter((key) => !(array && key === 'length'));
  if (array ? keys.length !== length : keys.length > MAX_ENTRIES) throw new TypeError('not plain data');
  const entries = keys.map((key, index) => {
    if (typeof key !== 'string' || key === '__proto__' || (array && key !== String(index))) throw new TypeError('not plain data');
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (property === undefined || !Object.hasOwn(property, 'value') || property.enumerable !== true) throw new TypeError('not plain data');
    return [key, copyPlainData(property.value, depth - 1)] as const;
  });
  if (array) return entries.map(([, entry]) => entry);
  return Object.assign(Object.create(null) as Record<string, unknown>, Object.fromEntries(entries));
}

const fromPlainData = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess((value) => {
    try {
      return copyPlainData(value, MAX_DEPTH);
    } catch {
      return undefined;
    }
  }, schema);

const text = (max: number) => z.string().min(1).max(max);
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const evidenceId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const evidenceListSchema = fromPlainData(
  z
    .array(z.strictObject({ id: evidenceId, text: text(4000) }))
    .max(50)
    .refine((items) => unique(items.map((item) => item.id))),
);

const statusRules = {
  supported: (value: string | null, cited: number) => value !== null && cited > 0,
  inferred: (value: string | null) => value !== null,
  missing: (value: string | null, cited: number) => value === null && cited === 0,
  contradictory: (value: string | null, cited: number) => value === null && cited > 0,
};

const claim = z
  .strictObject({
    status: z.enum(['supported', 'inferred', 'missing', 'contradictory']),
    value: text(2000).nullable(),
    evidenceIds: z.array(evidenceId).max(20).refine(unique),
  })
  .refine((entry) => statusRules[entry.status](entry.value, entry.evidenceIds.length));

export const claimSchema = fromPlainData(claim);

const claims = z.array(claim).max(20);
const taskOutput = <Shape extends z.ZodRawShape>(shape: Shape) => fromPlainData(z.strictObject(shape));

export const aiTaskOutputSchemas = Object.freeze({
  analyzeBusiness: taskOutput({ summary: claim, offering: claim, targetMarket: claim, valueProposition: claim }),
  suggestICP: taskOutput({ industries: claims, companySizes: claims, regions: claims, roles: claims, exclusions: claims }),
  classifySignal: taskOutput({ signalType: claim, relevance: claim }),
  qualifyLead: taskOutput({ fit: claim, intent: claim, reasons: claims }),
  generateMessage: taskOutput({ subject: text(200), body: text(5000), claims }),
  classifyReply: taskOutput({ category: claim }),
  draftReply: taskOutput({ body: text(5000), claims }),
  syntheticTest: taskOutput({ status: z.literal('ok'), echo: text(200) }),
});

export type AiTaskOutput<Task extends AiTask> = z.infer<(typeof aiTaskOutputSchemas)[Task]>;

export type AiTaskResult<Task extends AiTask> = { ok: true; data: AiTaskOutput<Task> } | { ok: false; code: 'invalid_schema' | 'unknown_evidence' };

function citedIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(citedIds);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, entry]) => (key === 'evidenceIds' ? (entry as string[]) : citedIds(entry)));
}

export function parseAiTaskOutput<Task extends AiTask>(task: Task, output: unknown, evidenceIds: ReadonlySet<string>): AiTaskResult<Task> {
  try {
    if (!AI_TASKS.includes(task)) return { ok: false, code: 'invalid_schema' };
    const parsed = aiTaskOutputSchemas[task].safeParse(output);
    if (!parsed.success) return { ok: false, code: 'invalid_schema' };
    if (!citedIds(parsed.data).every((id) => evidenceIds.has(id))) return { ok: false, code: 'unknown_evidence' };
    return { ok: true, data: parsed.data as AiTaskOutput<Task> };
  } catch {
    return { ok: false, code: 'invalid_schema' };
  }
}
