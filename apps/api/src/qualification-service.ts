/**
 * P04: AI qualification of a lead through the gateway. The model is given what is recorded about the company and the
 * contact's job title, never a name or an address, and every claim it makes must cite what it was given. The claims
 * change no score, review or eligibility. For Owners and Admins, like every AI task.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { ICP_FIELDS, type IcpCriteria } from '@osp/shared';
import { AiTaskService } from './ai-task-service.js';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { leadsOf } from './preview-service.js';
import { audit, withManager } from './tenant-actions.js';

const input = z.strictObject({ icpId: z.uuid() });
const SIGNALS_SENT = 10;
// Both look behind, so that a match is tried once where a run begins and the time stays in proportion to the text.
const ADDRESS = /(?<![^\s@<>(),;:"\\[\]])[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+/gu;
const DOMAIN = /(?<![\p{L}\p{N}-]|[\p{L}\p{N}-]\.)(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:\/\S*)?/giu;

/**
 * Free text from a source may name the person or the company. Addresses, domains and the names on record are taken
 * out. A name written any other way cannot be found, which the review records.
 */
export function withoutNames(text: string, names: Array<string | null | undefined>): string {
  const known = names.flatMap((name) => (name && name.trim().length > 1 ? [name.trim()] : [])).sort((a, b) => b.length - a.length);
  let out = text.replace(ADDRESS, '[removed]').replace(DOMAIN, '[removed]');
  for (const name of known) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), '[removed]');
  return out;
}

type Lead = Awaited<ReturnType<typeof leadsOf>>[number];

async function evidenceOf(tx: Tx, workspaceId: string, lead: Lead) {
  const { contact, company, signals } = lead;
  const names = [contact.firstName, contact.lastName, company?.name, company?.domain];
  const items: Array<{ id: string; text: string }> = [];
  const add = (id: string, text: string) => items.push({ id, text: withoutNames(text, names).slice(0, 4000) });
  if (contact.jobTitle) add('job-title', `Job title of the contact: ${contact.jobTitle}`);
  if (company?.country) add('company-country', `Company country: ${company.country}`);
  for (const fact of company?.facts ?? []) add(`company-${fact.field.replace('company_', '')}`, `Company ${fact.field.replace('company_', '')}: ${fact.value}`);
  const excerpts = new Map(
    (await tx.signal.findMany({ where: { workspaceId, id: { in: signals.map((signal) => signal.id) } }, select: { id: true, excerpt: true } })).map((one) => [one.id, one.excerpt]),
  );
  for (const signal of signals.slice(0, SIGNALS_SENT)) {
    add(`signal-${signal.id}`, `Signal of type ${signal.type ?? 'unknown'} dated ${signal.datedAt.toISOString().slice(0, 10)}: ${signal.title}\n${excerpts.get(signal.id) ?? ''}`);
  }
  return items;
}

const instructions = (criteria: IcpCriteria) =>
  [
    'Qualify this sales lead against the ideal customer profile below, using only the evidence.',
    'fit: how the company and role fit the profile. intent: what shows an interest in buying now. reasons: further points for a reviewer.',
    'Say missing where the evidence does not tell, and contradictory where it disagrees.',
    `Profile: ${JSON.stringify(Object.fromEntries(ICP_FIELDS.flatMap((field) => (criteria[field].length ? [[field, criteria[field]]] : []))))}`,
    `Excluded: ${JSON.stringify(Object.fromEntries(ICP_FIELDS.flatMap((field) => (criteria.exclusions[field].length ? [[field, criteria.exclusions[field]]] : []))))}`,
  ].join('\n');

@Injectable()
export class QualificationService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
    @Inject(AiTaskService) private readonly tasks: AiTaskService,
  ) {}

  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, workspaceId, 'credentials.manage', fn);
  }

  /** The contact, if it may be shown as a lead: not blocked and not past retention. */
  private async lead(tx: Tx, workspaceId: string, contactId: string): Promise<Lead> {
    const sources = (await tx.signalSource.findMany({ where: { workspaceId }, select: { id: true } })).map((source) => source.id);
    const [lead] = await leadsOf(tx, this.config.suppressionKey, workspaceId, sources, [contactId]);
    if (!lead) throw notFound();
    return lead;
  }

  request(actor: Actor, workspaceId: string, leadId: string, idempotencyKey: unknown, body: unknown) {
    const workspace = uuid(workspaceId);
    const contactId = uuid(leadId);
    return this.locked(actor, workspace, async (tx) => {
      const { icpId } = parse(input, body);
      const lead = await this.lead(tx, workspace, contactId);
      const profile = await tx.icpProfile.findFirst({ where: { workspaceId: workspace, id: icpId }, select: { currentVersion: true } });
      if (!profile) throw notFound();
      // A workspace that keeps no AI history keeps no claims either.
      if ((await tx.aiSettings.findUnique({ where: { workspaceId: workspace }, select: { noHistory: true } }))?.noHistory) {
        throw new ApiError(409, 'history_off', 'This workspace keeps no AI history, so a qualification cannot be kept');
      }
      const version = await tx.icpVersion.findFirstOrThrow({ where: { workspaceId: workspace, icpId, version: profile.currentVersion }, select: { criteria: true } });
      const evidence = await evidenceOf(tx, workspace, lead);
      if (!evidence.length) throw new ApiError(409, 'no_evidence', 'Nothing is recorded about this lead to qualify it on');
      const task = await this.tasks.enqueueIn(tx, workspace, actor, idempotencyKey, { task: 'qualifyLead', instructions: instructions(version.criteria as unknown as IcpCriteria), evidence });
      const existing = await tx.leadQualification.findUnique({ where: { taskId: task.id }, select: { id: true, contactId: true } });
      if (existing) {
        if (existing.contactId !== contactId) throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was used for a different task');
        return { id: existing.id, taskId: task.id };
      }
      const row = { id: randomUUID(), workspaceId: workspace, contactId, icpId, icpVersion: profile.currentVersion, taskId: task.id, createdById: actor.id };
      await tx.leadQualification.createMany({ data: [row] });
      await audit(tx, workspace, actor.id, 'lead.qualification_requested', 'contact', contactId);
      return { id: row.id, taskId: task.id };
    });
  }

  list(actor: Actor, workspaceId: string, leadId: string) {
    const workspace = uuid(workspaceId);
    const contactId = uuid(leadId);
    return this.locked(actor, workspace, async (tx) => {
      await this.lead(tx, workspace, contactId);
      const rows = await tx.leadQualification.findMany({ where: { workspaceId: workspace, contactId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 });
      const tasks = await tx.aiTask.findMany({ where: { workspaceId: workspace, id: { in: rows.map((row) => row.taskId) } }, select: { id: true, state: true, errorCode: true } });
      return {
        items: rows.map((row) => {
          const task = tasks.find((one) => one.id === row.taskId);
          return {
            id: row.id,
            icpId: row.icpId,
            icpVersion: row.icpVersion,
            // A task that has expired left claims, or it failed.
            state: row.claims ? 'succeeded' : (task?.state ?? 'failed'),
            error: row.claims ? null : (task?.errorCode ?? null),
            claims: row.claims,
            createdBy: row.createdById,
            createdAt: row.createdAt,
          };
        }),
      };
    });
  }
}
