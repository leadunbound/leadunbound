/**
 * P04: what is known about a prospective company. A person records industry, type and size with the page each came
 * from. On request, the company's own website is read through the safe fetcher, within a daily budget, when the
 * server has live fetching on. Nothing is extracted by itself and no person is read out of a page.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { COMPANY_FETCH_JOB, can, type Role } from '@osp/shared';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { screen } from './suppression-service.js';
import { audit, withLockedMembership } from './tenant-actions.js';

const FIELDS = ['industry', 'company_type', 'company_size'] as const;
const field = z.enum(FIELDS);
const factInput = z.strictObject({
  value: z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(1).max(100).refine((value) => !value.includes('\u0000'))),
  sourceUrl: z.url({ protocol: /^https?$/ }).max(2000),
});
/** A fetch that has not moved for this long is not running. */
const STALE_MS = 5 * 60_000;

type Fetched = { url?: string; retrievedAt?: string; pages?: Array<{ id: string; text: string }> } | null;

@Injectable()
export class EnrichmentService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, fn);
  }

  private async company(tx: Tx, workspaceId: string, id: string) {
    const company = await tx.company.findUnique({ where: { workspaceId_id: { workspaceId, id } }, select: { domain: true } });
    if (!company) throw notFound();
    return company;
  }

  /** Fetches requested today, in the whole workspace: what the budget counts, whatever came of them. */
  private used(tx: Tx, workspaceId: string) {
    return tx.job.count({ where: { workspaceId, type: COMPANY_FETCH_JOB, createdAt: { gte: new Date(new Date().setUTCHours(0, 0, 0, 0)) } } });
  }

  private latest(tx: Tx, workspaceId: string, companyId: string) {
    return tx.job.findFirst({
      where: { workspaceId, type: COMPANY_FETCH_JOB, input: { path: ['companyId'], equals: companyId } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, error: true, result: true },
    });
  }

  read(actor: Actor, workspaceId: string, companyId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.locked(actor, workspace, async (tx, role) => {
      await this.company(tx, workspace, id);
      const facts = await tx.companyFact.findMany({ where: { workspaceId: workspace, companyId: id }, orderBy: { field: 'asc' } });
      // Fetched text is for those who may ask for it.
      const job = can(role, 'workspace.update') ? await this.latest(tx, workspace, id) : null;
      const result = job?.result as Fetched;
      return {
        facts: facts.map((one) => ({ field: one.field, value: one.value, sourceUrl: one.sourceUrl, recordedBy: one.recordedById, recordedAt: one.recordedAt })),
        fetch: job && { status: job.status, error: job.error, url: result?.url ?? null, retrievedAt: result?.retrievedAt ?? null, pages: result?.pages ?? [] },
        budget: { used: await this.used(tx, workspace), limit: this.config.enrichment?.dailyLimit ?? 0 },
      };
    });
  }

  setFact(actor: Actor, workspaceId: string, companyId: string, name: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.locked(actor, workspace, async (tx, role) => {
      requirePermission(role, 'workspace.update');
      await this.company(tx, workspace, id);
      const key = { companyId: id, field: parse(field, name) };
      const data = { ...parse(factInput, body), recordedById: actor.id, recordedAt: new Date() };
      await tx.companyFact.upsert({ where: { companyId_field: key }, create: { ...key, ...data, workspaceId: workspace }, update: data, select: { companyId: true } });
      await audit(tx, workspace, actor.id, 'company.fact_recorded', 'company', id);
      return { field: key.field, value: data.value, sourceUrl: data.sourceUrl, recordedBy: actor.id, recordedAt: data.recordedAt };
    });
  }

  removeFact(actor: Actor, workspaceId: string, companyId: string, name: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.locked(actor, workspace, async (tx, role) => {
      requirePermission(role, 'workspace.update');
      const { count } = await tx.companyFact.deleteMany({ where: { workspaceId: workspace, companyId: id, field: parse(field, name) } });
      if (!count) throw notFound();
      await audit(tx, workspace, actor.id, 'company.fact_removed', 'company', id);
    });
  }

  request(actor: Actor, workspaceId: string, companyId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(companyId);
    return this.locked(actor, workspace, async (tx, role) => {
      requirePermission(role, 'workspace.update');
      const { domain } = await this.company(tx, workspace, id);
      if (!domain) throw new ApiError(409, 'no_website', 'No domain is recorded for this company');
      const [screened] = await screen(tx, this.config.suppressionKey, workspace, [domain]);
      if (screened === 'blocked') throw new ApiError(409, 'blocked', 'The company domain is on the blocklist');
      if (!this.config.enrichment) throw new ApiError(409, 'enrichment_disabled', 'Fetching company websites is off on this server');
      const last = await tx.job.findFirst({
        where: { workspaceId: workspace, type: COMPANY_FETCH_JOB, input: { path: ['companyId'], equals: id }, status: { in: ['queued', 'running'] }, updatedAt: { gt: new Date(Date.now() - STALE_MS) } },
        select: { id: true },
      });
      if (last) throw new ApiError(409, 'fetch_in_progress', 'A fetch is already running');
      if ((await this.used(tx, workspace)) >= this.config.enrichment.dailyLimit) throw new ApiError(429, 'daily_limit_reached', 'The daily limit for company websites is used up');
      const job = await tx.job.create({
        data: { workspaceId: workspace, type: COMPANY_FETCH_JOB, idempotencyKey: randomUUID(), createdById: actor.id, input: { companyId: id, url: `http://${domain}/` } },
        select: { id: true },
      });
      await tx.jobOutbox.create({ data: { jobId: job.id, workspaceId: workspace } });
      await audit(tx, workspace, actor.id, 'company.fetch_requested', 'company', id);
      return { fetchId: job.id };
    });
  }
}
