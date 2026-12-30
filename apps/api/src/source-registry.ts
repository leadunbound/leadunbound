/** SF-15: a source's dated terms review, its exclusion rules, its state and its coverage. */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { EXCLUSION_FIELDS, RSS_LIVE_ENABLED, SIGNAL_TYPES, SOURCE_FETCH_JOBS, type ExclusionField } from '@osp/shared';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { audit, withLockedMembership, withManager } from './tenant-actions.js';

const MAX_RULES = 100;
/** A fetch older than this is taken to have died, so it does not block the next and does not look alive. */
export const FETCH_STALE_MS = 10 * 60_000;
/** Kinds that read a third party, and so need its terms reviewed. */
const needsReview = (kind: string) => !['manual', 'webhook'].includes(kind);

export const SOURCE_SELECT = {
  id: true,
  name: true,
  kind: true,
  url: true,
  createdAt: true,
  enabled: true,
  termsReviewedOn: true,
  termsReviewedById: true,
  termsUrl: true,
  termsNotes: true,
};
type SourceRow = Awaited<ReturnType<Tx['signalSource']['findFirstOrThrow']>>;

async function findSource(tx: Tx, workspaceId: string, id: string) {
  const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId, id } }, select: SOURCE_SELECT });
  if (!source) throw notFound();
  return source;
}

/** Whether this many more fetches would pass the workspace's limit for the UTC day (CR-003 A). */
export async function overDailyLimit(tx: Tx, workspaceId: string, more: number): Promise<boolean> {
  const day = new Date(new Date().toISOString().slice(0, 10));
  const used = await tx.job.count({ where: { workspaceId, type: { in: SOURCE_FETCH_JOBS }, createdAt: { gte: day } } });
  const [limit] = await tx.$queryRaw<[{ n: number }]>`SELECT app_daily_fetch_limit() AS n`;
  return used + more > limit.n;
}

/** The last fetch and the last success, from the job records. */
async function runsOf(tx: Tx, workspaceId: string, sourceId: string) {
  const where = { workspaceId, type: { in: SOURCE_FETCH_JOBS }, input: { path: ['sourceId'], equals: sourceId } };
  const select = { status: true, error: true, result: true, updatedAt: true };
  const newest = { createdAt: 'desc' as const };
  const [last, succeeded] = [
    await tx.job.findFirst({ where, select, orderBy: newest }),
    await tx.job.findFirst({ where: { ...where, status: 'succeeded' }, select, orderBy: newest }),
  ];
  const stalled = last !== null && ['queued', 'running'].includes(last.status) && Date.now() - last.updatedAt.getTime() > FETCH_STALE_MS;
  return {
    lastRun: last && {
      status: stalled ? ('failed' as const) : last.status,
      error: stalled ? 'stalled' : last.error,
      at: last.updatedAt,
      result: last.result,
    },
    lastSuccessAt: succeeded?.updatedAt ?? null,
  };
}

/** Which kinds may be requested: the server setting, or a test server standing in (config.ts). */
type Fetchable = Pick<ApiConfig, 'tedLive' | 'tedTestOnly' | 'rssTestOnly'>;

export async function sourceView(tx: Tx, workspaceId: string, source: Omit<SourceRow, 'workspaceId' | 'webhookVersion' | 'webhookIssuedById'>, config: Fetchable = {}) {
  const { enabled, termsReviewedOn, termsReviewedById, termsUrl, termsNotes, ...shown } = source;
  const external = needsReview(source.kind);
  const fetched = source.kind === 'ted' || source.kind === 'rss';
  const live = source.kind === 'ted' ? config.tedLive || config.tedTestOnly : RSS_LIVE_ENABLED || config.rssTestOnly;
  const blockedReason = !external
    ? null
    : !termsReviewedOn
      ? 'terms_review_missing'
      : !enabled
        ? 'not_enabled'
        : !fetched
          ? 'no_adapter'
          : source.kind === 'rss' && !source.url
            ? 'no_feed_address'
            : !live
              ? 'live_use_disabled'
              : null;
  return {
    ...shown,
    // Manual entry and the workspace's own systems are not switched here.
    enabled: external ? enabled : null,
    review: termsReviewedOn ? { reviewedOn: termsReviewedOn.toISOString().slice(0, 10), reviewedById: termsReviewedById, termsUrl, notes: termsNotes } : null,
    blockedReason,
    nextRun: fetched ? 'manual only' : null,
    ...(fetched ? await runsOf(tx, workspaceId, source.id) : { lastRun: null, lastSuccessAt: null }),
  };
}

/** Records per country of the event, and how many of them leave each value unknown (CR-002 N14). */
async function coverageOf(tx: Tx, workspaceId: string, sourceId: string) {
  const groups = await tx.signal.groupBy({
    by: ['country'],
    where: { workspaceId, sightings: { some: { sourceId } } },
    _count: { _all: true, type: true, eventAt: true, language: true },
    orderBy: { country: 'asc' },
  });
  return groups.map(({ country, _count }) => ({
    country,
    records: _count._all,
    unknown: { type: _count._all - _count.type, eventDate: _count._all - _count.eventAt, language: _count._all - _count.language },
  }));
}

const text = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max).refine((value) => !value.includes('\u0000')));
const reviewInput = z.strictObject({
  reviewedOn: z.iso.date().refine((day) => day <= new Date().toISOString().slice(0, 10)),
  termsUrl: z.url({ protocol: /^https?$/ }).max(2048),
  notes: text(2000).optional(),
});
const enableInput = z.strictObject({ enabled: z.boolean() });

/** A rule's value in the form the report carries it. */
const RULE_VALUES: Record<ExclusionField, z.ZodType<string, string>> = {
  keyword: text(100),
  country: z.string().regex(/^[A-Z]{2}$/),
  language: z.string().regex(/^[a-z]{2,3}$/),
  type: z.enum(SIGNAL_TYPES),
  domain: z
    .string()
    .max(253)
    .transform((value) => value.trim().toLowerCase())
    .pipe(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)),
};
const ruleInput = z.strictObject({ field: z.enum(EXCLUSION_FIELDS), value: z.string() });
const RULE_SELECT = { id: true, field: true, value: true, excludedCount: true, lastExcludedAt: true, createdAt: true };

@Injectable()
export class SourceRegistryService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  private manage<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, workspaceId, 'workspace.update', fn);
  }

  private async view(tx: Tx, workspaceId: string, id: string) {
    return sourceView(tx, workspaceId, await findSource(tx, workspaceId, id), this.config);
  }

  get(actor: Actor, workspaceId: string, sourceId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return withLockedMembership(this.db, actor, workspace, async (tx) => ({
      ...(await this.view(tx, workspace, id)),
      exclusions: await tx.sourceExclusion.findMany({
        where: { workspaceId: workspace, sourceId: id },
        select: RULE_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      coverage: await coverageOf(tx, workspace, id),
    }));
  }

  /** A person states that they read the source's terms on that day. It enables nothing by itself. */
  review(actor: Actor, workspaceId: string, sourceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return this.manage(actor, workspace, async (tx) => {
      const input = parse(reviewInput, body);
      await findSource(tx, workspace, id);
      await tx.signalSource.update({
        where: { workspaceId_id: { workspaceId: workspace, id } },
        data: { termsReviewedOn: new Date(input.reviewedOn), termsReviewedById: actor.id, termsUrl: input.termsUrl, termsNotes: input.notes ?? null },
        select: { id: true },
      });
      await audit(tx, workspace, actor.id, 'source.reviewed', 'signal_source', id);
      return this.view(tx, workspace, id);
    });
  }

  setEnabled(actor: Actor, workspaceId: string, sourceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return this.manage(actor, workspace, async (tx) => {
      const { enabled } = parse(enableInput, body);
      const source = await findSource(tx, workspace, id);
      if (!needsReview(source.kind)) throw new ApiError(409, 'not_applicable', 'This source is not switched on or off');
      if (enabled && !source.termsReviewedOn) throw new ApiError(409, 'review_required', "Record the review of this source's terms first");
      if (enabled !== source.enabled) {
        await tx.signalSource.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { enabled }, select: { id: true } });
        await audit(tx, workspace, actor.id, enabled ? 'source.enabled' : 'source.disabled', 'signal_source', id);
      }
      return this.view(tx, workspace, id);
    });
  }

  addExclusion(actor: Actor, workspaceId: string, sourceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return this.manage(actor, workspace, async (tx) => {
      const input = parse(ruleInput, body);
      const { value } = parse(z.strictObject({ value: RULE_VALUES[input.field] }), { value: input.value });
      await findSource(tx, workspace, id);
      const rules = await tx.sourceExclusion.findMany({ where: { workspaceId: workspace, sourceId: id }, select: RULE_SELECT });
      const held = rules.find((rule) => rule.field === input.field && rule.value === value);
      if (held) return held;
      if (rules.length >= MAX_RULES) throw new ApiError(409, 'too_many_rules', `A source has at most ${MAX_RULES} exclusion rules`);
      const rule = await tx.sourceExclusion.create({ data: { workspaceId: workspace, sourceId: id, field: input.field, value }, select: RULE_SELECT });
      await audit(tx, workspace, actor.id, 'source.exclusion_added', 'signal_source', id);
      return rule;
    });
  }

  removeExclusion(actor: Actor, workspaceId: string, sourceId: string, ruleId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    const rule = uuid(ruleId);
    return this.manage(actor, workspace, async (tx) => {
      const { count } = await tx.sourceExclusion.deleteMany({ where: { workspaceId: workspace, sourceId: id, id: rule } });
      if (!count) throw notFound();
      await audit(tx, workspace, actor.id, 'source.exclusion_removed', 'signal_source', id);
    });
  }
}
