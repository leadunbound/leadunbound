import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma, contentHash, countExcluded, exclusionRules, storeSignal, type PrismaClient, type Tx } from '@osp/database';
import {
  SIGNAL_TYPES,
  RSS_FETCH_JOB,
  RSS_LIVE_ENABLED,
  TED_FETCH_JOB,
  compareRanks,
  excludedBy,
  matchAnyIcp,
  normalizeSignal,
  rankSignal,
  type IcpCriteria,
  type Rank,
} from '@osp/shared';
import { TED_MAX_PAGE } from '@osp/shared/ted';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { FETCH_STALE_MS, SOURCE_SELECT, overDailyLimit, sourceView } from './source-registry.js';
import { audit, withLockedMembership, withManager } from './tenant-actions.js';

const SOURCE_KINDS = ['manual', 'website', 'rss', 'ted', 'webhook'] as const;
const PAGE_LIMIT = 100;

const text = (max: number) =>
  z
    .string()
    .transform((value) => Buffer.from(value, 'utf8').toString('utf8').normalize('NFC').trim())
    .pipe(z.string().min(1).max(max).refine((value) => !value.includes('\u0000')));
/** The API only shows or queues such an address; only the worker's guarded fetcher requests one. */
export const webUrl = z
  .string()
  .max(2048)
  .transform((value, context) => {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      context.addIssue({ code: 'custom' });
      return z.NEVER;
    }
    url.hash = '';
    return url.href;
  })
  .pipe(z.string().max(2048));
const domain = z
  .string()
  .max(253)
  .transform((value, context) => {
    const candidate = `http://${value.trim()}`;
    const url = URL.canParse(candidate) ? new URL(candidate) : null;
    const host = url?.hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (!url || url.pathname !== '/' || url.port || url.username || url.search || !host || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
      context.addIssue({ code: 'custom' });
      return z.NEVER;
    }
    return host;
  });
const country = z.string().regex(/^[A-Z]{2}$/);
const language = z.string().regex(/^[a-z]{2,3}$/);
/** Where a country or language came from: said by the record's source, or a person's own entry. */
const valueSource = z.enum(['stated', 'entered']);
const when = z.union([z.iso.datetime({ offset: true }), z.iso.date()]).transform((value) => new Date(value));

/** An end date includes its whole day. */
const until = z.union([z.iso.datetime({ offset: true }).transform((value) => new Date(value)), z.iso.date().transform((value) => new Date(`${value}T23:59:59.999Z`))]);

const place = {
  country: country.optional(),
  countrySource: valueSource.optional(),
  language: language.optional(),
  languageSource: valueSource.optional(),
};
const sourcesPaired = (input: { country?: string; countrySource?: string; language?: string; languageSource?: string }) =>
  (input.countrySource === undefined || input.country !== undefined) && (input.languageSource === undefined || input.language !== undefined);
/** `unsaid` is where a value came from when the report does not say: a person's entry, or the sending system. */
const placeOf = (input: { country?: string; countrySource?: string; language?: string; languageSource?: string }, unsaid: 'entered' | 'stated' = 'entered') => ({
  country: input.country ?? null,
  countrySource: input.country ? (input.countrySource ?? unsaid) : null,
  language: input.language ?? null,
  languageSource: input.language ? (input.languageSource ?? unsaid) : null,
});

const sourceInput = z.strictObject({ name: text(100), kind: z.enum(SOURCE_KINDS), url: webUrl.optional() });
export const signalInput = z
  .strictObject({
    sourceId: z.uuid(),
    externalId: text(200).optional(),
    type: z.enum(SIGNAL_TYPES).optional(),
    title: text(300),
    url: webUrl,
    eventDate: when.optional(),
    excerpt: text(2000).optional(),
    ...place,
  })
  .refine(sourcesPaired, { path: ['countrySource'] });
const stateInput = z
  .strictObject({ state: z.enum(['new', 'saved', 'dismissed']), reason: z.enum(['role', 'industry', 'location', 'company_size', 'other']).optional() })
  .refine((input) => (input.state === 'dismissed') === (input.reason !== undefined), { path: ['reason'] });
const convertInput = z.union([
  z.strictObject({ companyId: z.uuid() }),
  z.strictObject({ name: text(200), domain: domain.optional(), confirmNew: z.boolean().optional(), ...place }).refine(sourcesPaired, { path: ['countrySource'] }),
]);

/** A correction states the new value; `null` makes it unknown. Title and event date are not correctable. */
const signalCorrection = z
  .strictObject({ type: z.enum(SIGNAL_TYPES).nullable(), country: country.nullable(), language: language.nullable() })
  .partial()
  .refine((input) => Object.keys(input).length > 0);
const companyCorrection = z
  .strictObject({ name: text(200), domain: domain.nullable(), country: country.nullable(), language: language.nullable() })
  .partial()
  .extend({ confirmNew: z.boolean().optional() })
  .refine((input) => Object.keys(input).some((name) => name !== 'confirmNew'));

/** The values a signal held before its first correction. */
type Reported = Partial<Record<'type' | 'country' | 'countrySource' | 'language' | 'languageSource', string | null>>;

const fetchInput = z.strictObject({ query: text(1000), page: z.int().min(1).max(TED_MAX_PAGE).default(1) });
const sourceRemoval = z.strictObject({ confirmation: z.literal('delete').optional() });
const paging = { limit: z.coerce.number().int().min(1).max(PAGE_LIMIT).default(50), cursor: z.string().max(200).optional() };
const known = <T extends z.ZodType>(value: T) => z.union([z.literal('unknown'), value]).optional();
const signalQuery = z.strictObject({
  type: known(z.enum(SIGNAL_TYPES)),
  sourceId: z.uuid().optional(),
  country: known(country),
  language: known(language),
  from: when.optional(),
  to: until.optional(),
  state: z.enum(['new', 'saved', 'dismissed', 'converted']).optional(),
  q: text(100).optional(),
  /** `priority` is PG-12's order; `recency` is by date. */
  sort: z.enum(['recency', 'priority']).default('recency'),
  /** The ICP matched against; without one, all of them (PG-14). */
  icpId: z.uuid().optional(),
  icpMatch: z.enum(['match', 'no_match', 'unknown']).optional(),
  ...paging,
  cursor: z.string().max(400).optional(),
});
const companyQuery = z.strictObject({ country: known(country), language: known(language), q: text(100).optional(), ...paging });

const range = (max: number) => z.int().min(1).max(max);
/** The approved periods are the defaults and the maximums; the database enforces the same ranges. */
const DEFAULT_RETENTION = { excerptDays: 90, signalDays: 180, keptSignalMonths: 24, companyMonths: 24, contactMonths: 12, processingRecordMonths: 36 };
const retentionInput = z
  .strictObject({ excerptDays: range(90), signalDays: range(180), keptSignalMonths: range(24), companyMonths: range(24), contactMonths: range(12), processingRecordMonths: range(36) })
  .partial()
  .extend({ confirmation: z.literal('delete').optional() })
  .refine((input) => Object.keys(input).some((name) => name !== 'confirmation'));

type Retention = typeof DEFAULT_RETENTION;

export async function retentionOf(tx: Tx, workspaceId: string): Promise<Retention> {
  const select = { excerptDays: true, signalDays: true, keptSignalMonths: true, companyMonths: true, contactMonths: true, processingRecordMonths: true };
  // No row means the defaults, as the database function assumes.
  return (await tx.retentionSettings.findUnique({ where: { workspaceId }, select })) ?? DEFAULT_RETENTION;
}

const DAY = 86_400_000;
/** As PostgreSQL adds months: the day is clamped to the end of the month. */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(date.getUTCDate(), last));
  return result;
}

export const nameKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
function cursorOf(value: string | undefined): { at: Date; id: string } | null {
  if (value === undefined) return null;
  try {
    const [at, id] = JSON.parse(Buffer.from(value, 'base64url').toString()) as [string, string];
    return parse(z.strictObject({ at: when, id: z.uuid() }), { at, id });
  } catch {
    throw new ApiError(422, 'validation_failed', 'Invalid fields: cursor');
  }
}
const nextCursor = (at: Date, id: string) => Buffer.from(JSON.stringify([at.toISOString(), id])).toString('base64url');

const SIGNAL_INCLUDE = {
  sightings: { include: { source: { select: { name: true } } }, orderBy: [{ retrievedAt: 'asc' as const }, { id: 'asc' as const }] },
  companies: { include: { company: { select: { name: true, domain: true, country: true, countrySource: true, language: true, languageSource: true, facts: { select: { field: true, value: true } } } } } },
};

async function findSignal(tx: Tx, workspaceId: string, id: string) {
  const signal = await tx.signal.findUnique({ where: { workspaceId_id: { workspaceId, id } }, include: SIGNAL_INCLUDE });
  if (!signal) throw notFound();
  return signal;
}
type SignalRow = Awaited<ReturnType<typeof findSignal>>;

function signalView(row: SignalRow, retention: Retention) {
  return {
    id: row.id,
    type: row.type,
    typeBasis: row.typeBasis,
    // Intake asks no provider, and says so (CR-003 A).
    aiClassification: 'skipped' as const,
    title: row.title,
    url: row.url,
    eventDate: row.eventAt,
    retrievedAt: row.retrievedAt,
    excerpt: row.excerpt,
    country: row.country,
    countrySource: row.countrySource,
    language: row.language,
    languageSource: row.languageSource,
    reported: row.reported as Reported | null,
    firstOrigin: row.firstOrigin,
    state: row.state,
    dismissReason: row.dismissReason,
    expiresAt: row.keptAt ? addMonths(row.keptAt, retention.keptSignalMonths) : new Date(row.datedAt.getTime() + retention.signalDays * DAY),
    sources: row.sightings.map((entry) => ({
      sourceId: entry.sourceId,
      sourceName: entry.source.name,
      origin: entry.origin,
      url: entry.url,
      retrievedAt: entry.retrievedAt,
    })),
    // The facts are for matching; the company screen shows them with their sources.
    companies: row.companies.map(({ companyId, company: { name, domain, country, countrySource, language, languageSource }, matchMethod, identity }) => ({ id: companyId, name, domain, country, countrySource, language, languageSource, matchMethod, identity })),
  };
}

const COMPANY_SELECT = {
  id: true,
  name: true,
  domain: true,
  country: true,
  countrySource: true,
  language: true,
  languageSource: true,
  firstOrigin: true,
  createdAt: true,
  lastActivityAt: true,
};

async function companyView(tx: Tx, workspaceId: string, id: string) {
  const company = await tx.company.findUnique({
    where: { workspaceId_id: { workspaceId, id } },
    select: {
      ...COMPANY_SELECT,
      sources: { select: { origin: true, signalId: true, recordedAt: true }, orderBy: { recordedAt: 'asc' } },
      signals: { select: { matchMethod: true, identity: true, signal: { select: { id: true, title: true, url: true } } } },
    },
  });
  if (!company) throw notFound();
  return { ...company, signals: company.signals.map(({ signal, matchMethod, identity }) => ({ ...signal, matchMethod, identity })) };
}

type Recorded =
  | { excluded: Awaited<ReturnType<typeof exclusionRules>>[number] }
  | { pastRetention: true }
  | { signalId: string; created: boolean; retention: Retention };

/**
 * A report of an event sent to the API, by a person or the workspace's own system (SF-16): the normalization,
 * exclusion rules, duplicate rules and retention of every source. The caller holds the workspace lock.
 */
export async function recordSignal(
  tx: Tx,
  workspaceId: string,
  input: z.infer<typeof signalInput>,
  origin: 'manual' | 'webhook',
  actorId: string,
): Promise<Recorded> {
  const now = new Date();
  const report = normalizeSignal({ ...input, eventDate: input.eventDate?.toISOString() });
  if (!report) throw new ApiError(422, 'validation_failed', 'Invalid fields: title, url');

  const rule = excludedBy(report, await exclusionRules(tx, workspaceId, input.sourceId));
  if (rule) {
    await countExcluded(tx, rule.id, 1, now);
    return { excluded: rule };
  }

  const retention = await retentionOf(tx, workspaceId);
  const stored = await storeSignal(tx, workspaceId, {
    report,
    origin,
    eventAt: input.eventDate ?? null,
    place: placeOf(input, origin === 'manual' ? 'entered' : 'stated'),
    now,
    signalDays: retention.signalDays,
  });
  if (!stored) return { pastRetention: true as const };
  if (stored.created) await audit(tx, workspaceId, actorId, 'signal.created', 'signal', stored.signalId);
  return { ...stored, retention };
}

/** A cursor in priority order also carries the moment the order was computed for, so pages agree. */
const priorityCursorInput = z.strictObject({ now: when, keys: z.tuple([z.int(), z.int(), z.int(), z.number()]), id: z.uuid() });
function priorityCursorOf(value: string | undefined) {
  if (value === undefined) return null;
  try {
    return parse(priorityCursorInput, JSON.parse(Buffer.from(value, 'base64url').toString()));
  } catch {
    throw new ApiError(422, 'validation_failed', 'Invalid fields: cursor');
  }
}
const priorityCursor = (now: Date, rank: Rank) => Buffer.from(JSON.stringify({ now: now.toISOString(), keys: rank.keys, id: rank.id })).toString('base64url');

/** The ICPs to match against, at their current versions. */
async function icpsOf(tx: Tx, workspaceId: string, id: string | undefined) {
  const profiles = await tx.icpProfile.findMany({
    where: { workspaceId, id },
    select: { id: true, name: true, currentVersion: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (id && !profiles.length) throw notFound();
  if (!profiles.length) return [];
  const versions = await tx.icpVersion.findMany({
    where: { workspaceId, OR: profiles.map((profile) => ({ icpId: profile.id, version: profile.currentVersion })) },
    select: { icpId: true, criteria: true },
  });
  const criteria = new Map(versions.map((version) => [version.icpId, version.criteria as unknown as IcpCriteria]));
  return profiles.map((profile) => ({ id: profile.id, name: profile.name, criteria: criteria.get(profile.id)! }));
}

/**
 * What is recorded that an ICP can be compared with: the country and the recorded industry, type and size. An ICP
 * describes companies, so only a linked company's counts; where an event happened says nothing about where a company
 * is. Roles belong to people, not to signals.
 */
function subjectOf(signal: { companies: Array<{ company: { country: string | null; facts: Array<{ field: string; value: string }> } }> }) {
  const all = (values: string[]) => (values.length ? [...new Set(values)].sort() : null);
  const fact = (field: string) => all(signal.companies.flatMap((link) => link.company.facts.flatMap((one) => (one.field === field ? [one.value] : []))));
  return {
    countries: all(signal.companies.flatMap((link) => link.company.country ?? [])),
    industries: fact('industry'),
    companyTypes: fact('company_type'),
    companySizes: fact('company_size'),
  };
}

/** Saving, converting and reopening a signal are activity of its companies. */
const touchCompanies = (tx: Tx, workspaceId: string, signalId: string) =>
  tx.company.updateMany({ where: { workspaceId, signals: { some: { signalId } } }, data: { lastActivityAt: new Date() } });

@Injectable()
export class SignalsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  private read<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, uuid(workspaceId), fn);
  }

  /** Writes hold the workspace lock, so the same event arriving twice at once is recorded once. */
  private write<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, uuid(workspaceId), fn);
  }

  private manage<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, uuid(workspaceId), 'workspace.update', fn);
  }

  listSources(actor: Actor, workspaceId: string) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => {
      const sources = await tx.signalSource.findMany({ where: { workspaceId: workspace }, select: SOURCE_SELECT, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const items = [];
      for (const source of sources) items.push(await sourceView(tx, workspace, source, this.config));
      return { items };
    });
  }

  createSource(actor: Actor, workspaceId: string, body: unknown) {
    return this.manage(actor, workspaceId, async (tx) => {
      const id = uuid(workspaceId);
      const input = parse(sourceInput, body);
      const source = await tx.signalSource.create({ data: { workspaceId: id, ...input }, select: SOURCE_SELECT });
      await audit(tx, id, actor.id, 'source.created', 'signal_source', source.id);
      return sourceView(tx, id, source, this.config);
    });
  }

  /**
   * Queues one page of a TED search, or one read of a source's feed. The worker sends it; while live use of the
   * kind is disabled it is refused here.
   */
  fetchSource(actor: Actor, workspaceId: string, sourceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return this.manage(actor, workspace, async (tx) => {
      const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: { kind: true, enabled: true, url: true } });
      if (!source) throw notFound();
      // The code predates feeds and is kept: it now means a kind that is not fetched.
      if (source.kind !== 'ted' && source.kind !== 'rss') throw new ApiError(409, 'not_a_ted_source', 'Only a TED or RSS source can be fetched');
      const rss = source.kind === 'rss';
      const input = rss ? parse(z.strictObject({}), body ?? {}) : parse(fetchInput, body);
      if (rss ? !RSS_LIVE_ENABLED && !this.config.rssTestOnly : !this.config.tedLive && !this.config.tedTestOnly) {
        throw new ApiError(409, 'source_disabled', rss ? 'RSS is not enabled: its terms and privacy review are outstanding' : 'Live TED requests are switched off on this installation');
      }
      // Enabled implies a recorded terms review; the database holds that.
      if (!source.enabled) throw new ApiError(409, 'source_not_enabled', 'Record the review of the source terms and enable the source first');
      if (rss && !source.url) throw new ApiError(409, 'no_feed_address', 'This source has no feed address');
      const type = rss ? RSS_FETCH_JOB : TED_FETCH_JOB;
      const active = await tx.job.findFirst({
        where: { workspaceId: workspace, type, status: { in: ['queued', 'running'] }, updatedAt: { gt: new Date(Date.now() - FETCH_STALE_MS) } },
        select: { id: true },
      });
      if (active) throw new ApiError(409, 'fetch_in_progress', 'A fetch is already running');
      if (await overDailyLimit(tx, workspace, 1)) throw new ApiError(409, 'daily_limit_reached', "Today's fetch limit is reached");
      const job = await tx.job.create({
        data: { workspaceId: workspace, type, idempotencyKey: randomUUID(), createdById: actor.id, input: { sourceId: id, ...input } },
        select: { id: true, status: true },
      });
      await tx.jobOutbox.create({ data: { jobId: job.id, workspaceId: workspace } });
      await audit(tx, workspace, actor.id, 'source.fetch_requested', 'signal_source', id);
      return job;
    });
  }

  /**
   * CR-004 withdrawal: signals that only this source reported go with it. One that another source also reports
   * stays, with its first origin. If this source reported it first, what a record keeps beyond one report is not
   * known to come from anyone else: the excerpt, type, event day, country and language become unknown, and the
   * address becomes a remaining one. The title stays, as the others matched on it. The retention clock is not moved.
   * Companies and everything else are untouched.
   */
  removeSource(actor: Actor, workspaceId: string, sourceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return this.manage(actor, workspace, async (tx) => {
      const { confirmation } = parse(sourceRemoval, query);
      const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: { id: true } });
      if (!source) throw notFound();
      if (confirmation !== 'delete') {
        throw new ApiError(409, 'confirmation_required', 'This deletes the source and every signal only it reported. Send confirmation "delete"');
      }
      const { count: deletedSignals } = await tx.signal.deleteMany({
        where: { workspaceId: workspace, sightings: { some: { sourceId: id }, every: { sourceId: id } } },
      });
      const shared = await tx.signal.findMany({
        where: { workspaceId: workspace, sightings: { some: { sourceId: id } } },
        select: { id: true, title: true, url: true, retrievedAt: true, sightings: { select: { sourceId: true, url: true, retrievedAt: true }, orderBy: [{ retrievedAt: 'asc' }, { id: 'asc' }] } },
      });
      for (const record of shared) {
        const remaining = record.sightings.filter((seen) => seen.sourceId !== id);
        // A record is created with its first sighting, at the same moment. An address only this source gave goes too.
        const wroteIt = record.sightings.some((seen) => seen.sourceId === id && seen.retrievedAt.getTime() === record.retrievedAt.getTime());
        if (!wroteIt && remaining.some((seen) => seen.url === record.url)) continue;
        await tx.signal.update({
          where: { workspaceId_id: { workspaceId: workspace, id: record.id } },
          data: {
            url: remaining[0]!.url,
            excerpt: null,
            reported: Prisma.DbNull,
            type: null,
            typeBasis: null,
            eventAt: null,
            country: null,
            countrySource: null,
            language: null,
            languageSource: null,
            contentHash: contentHash(record.title, null),
          },
          select: { id: true },
        });
      }
      await tx.signalSource.delete({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'source.deleted', 'signal_source', id);
      return { deletedSignals, keptSignals: shared.length };
    });
  }

  list(actor: Actor, workspaceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => {
      const input = parse(signalQuery, query);
      const byPriority = input.sort === 'priority';
      const priorityAfter = byPriority ? priorityCursorOf(input.cursor) : null;
      const after = byPriority ? null : cursorOf(input.cursor);
      const value = (given: string | undefined) => (given === 'unknown' ? null : given);
      const icps = await icpsOf(tx, workspace, input.icpId);
      const where = {
        workspaceId: workspace,
        type: value(input.type),
        country: value(input.country),
        language: value(input.language),
        datedAt: { gte: input.from, lte: input.to },
        // A dismissed signal returns only when asked for.
        state: input.state && input.state !== 'converted' ? input.state : { not: 'dismissed' },
        ...(input.state === 'converted' ? { companies: { some: {} } } : {}),
        ...(input.sourceId ? { sightings: { some: { sourceId: input.sourceId } } } : {}),
        AND: [
          input.q ? { OR: [{ title: { contains: like(input.q), mode: 'insensitive' as const } }, { excerpt: { contains: like(input.q), mode: 'insensitive' as const } }] } : {},
        ] as object[],
      };
      const match = (signal: Parameters<typeof subjectOf>[0]) => matchAnyIcp(icps, subjectOf(signal));

      let rows: SignalRow[];
      let next: string | null = null;
      const reasons = new Map<string, string[]>();
      if (!byPriority && !input.icpMatch) {
        if (after) where.AND.push({ OR: [{ datedAt: { lt: after.at } }, { datedAt: after.at, id: { lt: after.id } }] });
        const found = await tx.signal.findMany({ where, include: SIGNAL_INCLUDE, orderBy: [{ datedAt: 'desc' }, { id: 'desc' }], take: input.limit + 1 });
        rows = found.slice(0, input.limit);
        const last = rows.at(-1);
        if (found.length > input.limit && last) next = nextCursor(last.datedAt, last.id);
      } else {
        // The order and the outcome are computed, not stored, so every candidate is read before the page is cut.
        const all = await tx.signal.findMany({
          where,
          select: { id: true, type: true, eventAt: true, retrievedAt: true, datedAt: true, companies: { select: { company: { select: { country: true, facts: { select: { field: true, value: true } } } } } } },
          orderBy: [{ datedAt: 'desc' }, { id: 'desc' }],
        });
        const candidates = all.map((signal) => ({ signal, outcome: match(signal).outcome })).filter(({ outcome }) => !input.icpMatch || outcome === input.icpMatch);
        const now = priorityAfter?.now ?? new Date();
        let ids: string[];
        if (byPriority) {
          const ranked = candidates
            .map(({ signal, outcome }) => rankSignal({ ...signal, icp: outcome === 'unknown' ? null : outcome }, now))
            .sort(compareRanks)
            .filter((rank) => !priorityAfter || compareRanks(rank, priorityAfter) > 0);
          const page = ranked.slice(0, input.limit);
          for (const rank of page) reasons.set(rank.id, rank.reasons);
          ids = page.map((rank) => rank.id);
          if (ranked.length > input.limit) next = priorityCursor(now, page.at(-1)!);
        } else {
          const older = candidates.filter(
            ({ signal }) => !after || signal.datedAt < after.at || (signal.datedAt.getTime() === after.at.getTime() && signal.id < after.id),
          );
          const page = older.slice(0, input.limit).map(({ signal }) => signal);
          ids = page.map((signal) => signal.id);
          if (older.length > input.limit) next = nextCursor(page.at(-1)!.datedAt, page.at(-1)!.id);
        }
        const found = new Map((await tx.signal.findMany({ where: { workspaceId: workspace, id: { in: ids } }, include: SIGNAL_INCLUDE })).map((row) => [row.id, row]));
        rows = ids.flatMap((id) => found.get(id) ?? []);
      }

      const retention = await retentionOf(tx, workspace);
      const names = new Map(icps.map((icp) => [icp.id, icp.name]));
      return {
        items: rows.map((row) => {
          const { outcome, results } = match(row);
          return {
            ...signalView(row, retention),
            icp: { outcome, results: results.map((result) => ({ ...result, name: names.get(result.id)! })) },
            priority: reasons.has(row.id) ? { reasons: reasons.get(row.id)! } : null,
          };
        }),
        nextCursor: next,
      };
    });
  }

  get(actor: Actor, workspaceId: string, signalId: string) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => signalView(await findSignal(tx, workspace, uuid(signalId)), await retentionOf(tx, workspace)));
  }

  /** A person's report of an event. The same event again adds its source to the record that exists. */
  async create(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const outcome = await this.write(actor, workspace, async (tx) => {
      const input = parse(signalInput, body);
      const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id: input.sourceId } }, select: { id: true } });
      if (!source) throw notFound();
      const recorded = await recordSignal(tx, workspace, input, 'manual', actor.id);
      if ('excluded' in recorded) return recorded;
      if ('pastRetention' in recorded) throw new ApiError(409, 'past_retention', 'The event is older than the retention period for signals');
      const { signalId, created, retention } = recorded;
      return { created, signal: signalView(await findSignal(tx, workspace, signalId), retention) };
    });
    // Refused after the transaction, so that the count stays.
    if ('excluded' in outcome) {
      const { field, value } = outcome.excluded;
      throw new ApiError(409, 'excluded_by_source', `Excluded by this source's rule: ${field} "${value}"`);
    }
    return outcome;
  }

  setState(actor: Actor, workspaceId: string, signalId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(signalId);
    return this.write(actor, workspace, async (tx) => {
      const input = parse(stateInput, body);
      const signal = await findSignal(tx, workspace, id);
      const now = new Date();
      // Only saving again renews the period; a converted signal otherwise keeps the clock it has.
      const keptAt = input.state === 'saved' ? now : signal.companies.length ? (signal.keptAt ?? now) : null;
      await tx.signal.update({
        where: { workspaceId_id: { workspaceId: workspace, id } },
        data: { state: input.state, dismissReason: input.reason ?? null, stateById: actor.id, stateAt: now, keptAt },
        select: { id: true },
      });
      // Saving and reopening are work on the company; dismissing an irrelevant signal is not.
      if (input.state === 'saved' || (input.state === 'new' && signal.state !== 'new')) await touchCompanies(tx, workspace, id);
      await audit(tx, workspace, actor.id, `signal.${input.state === 'new' ? 'reopened' : input.state}`, 'signal', id);
      return signalView(await findSignal(tx, workspace, id), await retentionOf(tx, workspace));
    });
  }

  /** Creates or links a company with the signal as its evidence. No contact is inferred. */
  convert(actor: Actor, workspaceId: string, signalId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(signalId);
    return this.write(actor, workspace, async (tx) => {
      const input = parse(convertInput, body);
      const signal = await findSignal(tx, workspace, id);
      let companyId: string;
      let matchMethod: 'new' | 'chosen' | 'domain' = 'new';
      let created = false;
      if ('companyId' in input) {
        const chosen = await tx.company.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id: input.companyId } }, select: { id: true } });
        if (!chosen) throw notFound();
        [companyId, matchMethod] = [chosen.id, 'chosen'];
      } else {
        const byDomain = input.domain
          ? await tx.company.findUnique({ where: { workspaceId_domain: { workspaceId: workspace, domain: input.domain } }, select: { id: true } })
          : null;
        if (byDomain) {
          [companyId, matchMethod] = [byDomain.id, 'domain'];
        } else {
          const key = nameKey(input.name);
          // A name is weak evidence: the same one in the same or an unknown country needs a person's decision.
          const similar = input.confirmNew
            ? null
            : await tx.company.findFirst({
                where: { workspaceId: workspace, nameKey: key, ...(input.country ? { OR: [{ country: input.country }, { country: null }] } : {}) },
                select: { id: true },
              });
          if (similar) throw new ApiError(409, 'possible_duplicate', `A company with this name exists: ${similar.id}`);
          companyId = randomUUID();
          created = true;
          await tx.company.create({
            data: { id: companyId, workspaceId: workspace, firstOrigin: signal.firstOrigin, name: input.name, nameKey: key, domain: input.domain ?? null, ...placeOf(input) },
            select: { id: true },
          });
          await audit(tx, workspace, actor.id, 'company.created', 'company', companyId);
        }
      }
      if (!signal.companies.some((link) => link.companyId === companyId)) {
        const identity = matchMethod === 'domain' ? 'unconfirmed' : 'confirmed';
        await tx.signalCompany.create({ data: { workspaceId: workspace, signalId: id, companyId, matchMethod, identity }, select: { signalId: true } });
        await tx.companySource.create({ data: { workspaceId: workspace, companyId, origin: signal.firstOrigin, signalId: id }, select: { id: true } });
        await audit(tx, workspace, actor.id, 'signal.converted', 'signal', id);
      }
      await tx.signal.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { keptAt: signal.keptAt ?? new Date() }, select: { id: true } });
      await touchCompanies(tx, workspace, id);
      return { created, company: await companyView(tx, workspace, companyId) };
    });
  }

  /**
   * An Owner's or Admin's correction. The sources, first origin and retention clock stay as they were, and the
   * first values are kept so that the same report arriving again is still recognised.
   */
  correct(actor: Actor, workspaceId: string, signalId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(signalId);
    return this.manage(actor, workspace, async (tx) => {
      const input = parse(signalCorrection, body);
      const signal = await findSignal(tx, workspace, id);
      const reported = { ...(signal.reported as Reported | null) };
      const data: Reported & { typeBasis?: 'stated' | null } = {};
      for (const field of ['type', 'country', 'language'] as const) {
        const value = input[field];
        if (value === undefined || value === signal[field]) continue;
        if (!(field in reported)) {
          // A rule's guess is not something the source reported.
          reported[field] = field === 'type' && signal.typeBasis === 'rule' ? null : signal[field];
          if (field !== 'type') reported[`${field}Source`] = signal[`${field}Source`];
        }
        data[field] = value;
        if (field === 'type') data.typeBasis = value === null ? null : 'stated';
        if (field !== 'type') data[`${field}Source`] = value === null ? null : 'entered';
      }
      if (Object.keys(data).length) {
        await tx.signal.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { ...data, reported }, select: { id: true } });
        await audit(tx, workspace, actor.id, 'signal.corrected', 'signal', id);
      }
      return signalView(await findSignal(tx, workspace, id), await retentionOf(tx, workspace));
    });
  }

  /** As `correct`, for a company. The duplicate rules of conversion hold for the corrected values. */
  correctCompany(actor: Actor, workspaceId: string, companyId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.manage(actor, workspace, async (tx) => {
      const { confirmNew, ...input } = parse(companyCorrection, body);
      const company = await tx.company.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: COMPANY_SELECT });
      if (!company) throw notFound();
      const changed = (field: 'name' | 'domain' | 'country' | 'language') => input[field] !== undefined && input[field] !== company[field];
      const data: Prisma.CompanyUpdateInput = {};
      if (changed('domain')) {
        const held = input.domain
          ? await tx.company.findUnique({ where: { workspaceId_domain: { workspaceId: workspace, domain: input.domain } }, select: { id: true } })
          : null;
        if (held) throw new ApiError(409, 'domain_in_use', `Another company has this domain: ${held.id}`);
        data.domain = input.domain;
      }
      const name = input.name ?? company.name;
      const place = input.country === undefined ? company.country : input.country;
      if ((changed('country') || nameKey(name) !== nameKey(company.name)) && !confirmNew) {
        const similar = await tx.company.findFirst({
          where: { workspaceId: workspace, id: { not: id }, nameKey: nameKey(name), ...(place ? { OR: [{ country: place }, { country: null }] } : {}) },
          select: { id: true },
        });
        if (similar) throw new ApiError(409, 'possible_duplicate', `A company with this name exists: ${similar.id}`);
      }
      if (changed('name')) Object.assign(data, { name: input.name, nameKey: nameKey(name) });
      for (const field of ['country', 'language'] as const) {
        if (changed(field)) Object.assign(data, { [field]: input[field], [`${field}Source`]: input[field] === null ? null : 'entered' });
      }
      if (Object.keys(data).length) {
        await tx.company.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data, select: { id: true } });
        await audit(tx, workspace, actor.id, 'company.corrected', 'company', id);
      }
      return companyView(tx, workspace, id);
    });
  }

  remove(actor: Actor, workspaceId: string, signalId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(signalId);
    return this.manage(actor, workspace, async (tx) => {
      const { count } = await tx.signal.deleteMany({ where: { workspaceId: workspace, id } });
      if (!count) throw notFound();
      await audit(tx, workspace, actor.id, 'signal.deleted', 'signal', id);
    });
  }

  listCompanies(actor: Actor, workspaceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => {
      const input = parse(companyQuery, query);
      const after = cursorOf(input.cursor);
      const value = (given: string | undefined) => (given === 'unknown' ? null : given);
      const rows = await tx.company.findMany({
        where: {
          workspaceId: workspace,
          country: value(input.country),
          language: value(input.language),
          ...(input.q ? { nameKey: { contains: like(nameKey(input.q)) } } : {}),
          ...(after ? { OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] } : {}),
        },
        select: COMPANY_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
      });
      const items = rows.slice(0, input.limit);
      const last = items.at(-1);
      return { items, nextCursor: rows.length > input.limit && last ? nextCursor(last.createdAt, last.id) : null };
    });
  }

  getCompany(actor: Actor, workspaceId: string, companyId: string) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, (tx) => companyView(tx, workspace, uuid(companyId)));
  }

  removeCompany(actor: Actor, workspaceId: string, companyId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.manage(actor, workspace, async (tx) => {
      const { count } = await tx.company.deleteMany({ where: { workspaceId: workspace, id } });
      if (!count) throw notFound();
      await audit(tx, workspace, actor.id, 'company.deleted', 'company', id);
    });
  }

  retention(actor: Actor, workspaceId: string) {
    const workspace = uuid(workspaceId);
    return this.manage(actor, workspace, (tx) => retentionOf(tx, workspace));
  }

  setRetention(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return this.manage(actor, workspace, async (tx) => {
      const { confirmation, ...input } = parse(retentionInput, body);
      const current = await retentionOf(tx, workspace);
      // As for the AI retention periods: data older than a shortened period is deleted for good.
      const shortened = (Object.keys(input) as (keyof Retention)[]).filter((name) => input[name]! < current[name]);
      if (shortened.length && confirmation !== 'delete') {
        throw new ApiError(409, 'confirmation_required', `Shortening deletes older data. Send confirmation "delete" to shorten: ${shortened.join(', ')}`);
      }
      await tx.retentionSettings.upsert({ where: { workspaceId: workspace }, create: { workspaceId: workspace, ...input }, update: input, select: { workspaceId: true } });
      await audit(tx, workspace, actor.id, 'retention.changed', 'workspace', workspace);
      return retentionOf(tx, workspace);
    });
  }
}

/** The search text is literal: Prisma passes LIKE wildcards through. */
function like(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}
