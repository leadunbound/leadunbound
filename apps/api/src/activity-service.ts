/**
 * SF-07: the private activity feed of a workspace (CR-003 B). A read model over records that already exist:
 * audit_logs for what people did, agent_runs and jobs for what ran. Nothing is written and nothing is made up.
 * Results, errors and payloads are never selected.
 */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type Prisma, type PrismaClient, type Tx } from '@osp/database';
import { SOURCE_FETCH_JOBS, WEBSITE_FETCH_JOB, can, type Role } from '@osp/shared';
import { toCsv } from '@osp/shared/csv';
import { ApiError, DB, parse, uuid, type Actor } from './http.js';
import { FETCH_STALE_MS } from './source-registry.js';
import { audit, withLockedMembership } from './tenant-actions.js';

/** Requests that a run or a job records itself, so that an action appears once. */
const RECORDED_ELSEWHERE = ['agent.run_requested', 'source.fetch_requested', 'knowledge.fetch_requested'];

/**
 * What members see: agent, discovery and lead events. An allow-list, so a new action is hidden from them until it
 * is added here. Membership, invitations, providers, settings, sources, the blocklist, exports and erasure are not.
 */
const MEMBER_ACTIONS = [
  'agent.created', 'agent.updated', 'agent.paused', 'agent.resumed',
  'signal.created', 'signal.converted', 'signal.corrected', 'signal.deleted',
  'company.created', 'company.corrected', 'company.deleted',
  'contact.corrected', 'lead.feedback', 'lead.approved', 'lead.rejected', 'preview.created', 'list.created',
];

/** How far the feed shows (owner, 2026-12-28). A limit on display only: no record is deleted here. */
const LOOKBACK_DAYS = 90;

const RUN = 'agent.run';
const FETCH = 'source.fetch';
const WEBSITE = 'website.read';
const AI_TASK = 'ai.task';
/** The most rows one export or report reads. It says so when there are more. */
const EXPORT_LIMIT = 5_000;

const day = z.iso.date();
const moment = z.iso.datetime({ offset: true });
const query = z.strictObject({
  type: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(),
  actorId: z.uuid().optional(),
  entityType: z.string().regex(/^[a-z_]+$/).optional(),
  entityId: z.string().min(1).max(100).optional(),
  from: z.union([moment, day]).transform((value) => new Date(value)).optional(),
  // An end date includes its whole day.
  to: z.union([moment.transform((value) => new Date(value)), day.transform((value) => new Date(`${value}T23:59:59.999Z`))]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});
type Filters = z.infer<typeof query>;

interface Position {
  at: Date;
  id: string;
}

function positionOf(cursor: string | undefined): Position | null {
  if (cursor === undefined) return null;
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [unknown, unknown];
    return parse(z.strictObject({ at: moment.transform((value) => new Date(value)), id: z.uuid() }), { at, id });
  } catch {
    throw new ApiError(422, 'validation_failed', 'Invalid fields: cursor');
  }
}
const cursorFor = ({ at, id }: Position) => Buffer.from(JSON.stringify([at.toISOString(), id])).toString('base64url');

/** Newest first; the id settles records of the same moment, the same way in each table and across them. */
const newestFirst = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
const newer = (a: Position, b: Position) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1);

const period = (filters: Filters, after: Position | null) => ({
  createdAt: { gte: filters.from, lte: filters.to },
  ...(after ? { AND: [{ OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] }] } : {}),
});

interface Entry extends Position {
  type: string;
  actorId: string | null;
  entity: { type: string; id: string };
  status?: string;
  trigger?: string;
  finishedAt?: Date | null;
}

/** Decisions by people. */
async function actions(tx: Tx, workspaceId: string, all: boolean, filters: Filters, after: Position | null, take: number): Promise<Entry[]> {
  const where: Prisma.AuditLogWhereInput = {
    workspaceId,
    ...period(filters, after),
    action: { equals: filters.type, notIn: RECORDED_ELSEWHERE, ...(all ? {} : { in: MEMBER_ACTIONS }) },
    actorUserId: filters.actorId,
    targetType: filters.entityType,
    targetId: filters.entityId,
  };
  const rows = await tx.auditLog.findMany({ where, orderBy: newestFirst, take, select: { id: true, createdAt: true, action: true, actorUserId: true, targetType: true, targetId: true } });
  return rows.map((row) => ({ id: row.id, at: row.createdAt, type: row.action, actorId: row.actorUserId, entity: { type: row.targetType, id: row.targetId } }));
}

/** Agent runs. A run someone asked for carries the person who made its jobs; a scheduled run has no actor. */
async function runs(tx: Tx, workspaceId: string, filters: Filters, after: Position | null, take: number): Promise<Entry[]> {
  if ((filters.type && filters.type !== RUN) || (filters.entityType && filters.entityType !== 'agent')) return [];
  if (filters.entityId && !z.uuid().safeParse(filters.entityId).success) return [];
  let asked: Prisma.AgentRunWhereInput = {};
  if (filters.actorId) {
    const made = await tx.job.findMany({ where: { workspaceId, createdById: filters.actorId, agentRunId: { not: null } }, select: { agentRunId: true }, distinct: ['agentRunId'] });
    asked = { trigger: { not: 'schedule' }, id: { in: made.map((job) => job.agentRunId!) } };
  }
  const rows = await tx.agentRun.findMany({
    where: { AND: [{ workspaceId, agentId: filters.entityId }, period(filters, after), asked] },
    orderBy: newestFirst,
    take,
    select: { id: true, createdAt: true, agentId: true, trigger: true, status: true, finishedAt: true },
  });
  const jobs = await tx.job.findMany({ where: { workspaceId, agentRunId: { in: rows.map((row) => row.id) } }, select: { agentRunId: true, createdById: true } });
  const askers = new Map(jobs.map((job) => [job.agentRunId, job.createdById]));
  return rows.map((row) => ({
    id: row.id,
    at: row.createdAt,
    type: RUN,
    actorId: row.trigger === 'schedule' ? null : (askers.get(row.id) ?? null),
    entity: { type: 'agent', id: row.agentId },
    status: row.status,
    trigger: row.trigger,
    finishedAt: row.finishedAt,
  }));
}

/** Source fetches and website reads that are not part of a run. Members see the source fetches: discovery. */
async function jobs(tx: Tx, workspaceId: string, all: boolean, filters: Filters, after: Position | null, take: number): Promise<Entry[]> {
  const visible = [...SOURCE_FETCH_JOBS, ...(all ? [WEBSITE_FETCH_JOB] : [])];
  const wanted = filters.type === undefined ? visible : filters.type === FETCH ? SOURCE_FETCH_JOBS : filters.type === WEBSITE && all ? [WEBSITE_FETCH_JOB] : [];
  if (!wanted.length || (filters.entityType && filters.entityType !== 'job')) return [];
  if (filters.entityId && !z.uuid().safeParse(filters.entityId).success) return [];
  const rows = await tx.job.findMany({
    where: { workspaceId, ...period(filters, after), type: { in: wanted }, agentRunId: null, createdById: filters.actorId, id: filters.entityId ? { equals: filters.entityId } : undefined },
    orderBy: newestFirst,
    take,
    select: { id: true, createdAt: true, updatedAt: true, type: true, status: true, createdById: true },
  });
  return rows.map((row) => ({
    id: row.id,
    at: row.createdAt,
    type: row.type === WEBSITE_FETCH_JOB ? WEBSITE : FETCH,
    actorId: row.createdById,
    entity: { type: 'job', id: row.id },
    // As the source and knowledge screens read it: one that stopped moving failed (R-41).
    status: ['queued', 'running'].includes(row.status) && Date.now() - row.updatedAt.getTime() > FETCH_STALE_MS ? 'failed' : row.status,
  }));
}

/** Tasks of a paired runner (ADR-030, P06 checkpoint). State and time only: no prompt, response or credential. */
async function runnerTasks(tx: Tx, workspaceId: string, filters: Filters, after: Position | null, take: number): Promise<Entry[]> {
  if ((filters.type && filters.type !== AI_TASK) || (filters.entityType && filters.entityType !== 'ai_task')) return [];
  if (filters.entityId && !z.uuid().safeParse(filters.entityId).success) return [];
  const rows = await tx.aiTask.findMany({
    where: { workspaceId, ...period(filters, after), providerKind: 'runner', createdById: filters.actorId, id: filters.entityId ? { equals: filters.entityId } : undefined },
    orderBy: newestFirst,
    take,
    select: { id: true, createdAt: true, state: true, createdById: true, completedAt: true },
  });
  return rows.map((row) => ({ id: row.id, at: row.createdAt, type: AI_TASK, actorId: row.createdById, entity: { type: 'ai_task', id: row.id }, status: row.state, finishedAt: row.completedAt }));
}

/** Everything this person may see under these filters, newest first, at most `take` of each kind. */
async function collect(tx: Tx, workspaceId: string, role: Role, input: unknown, take?: number) {
  const asked = parse(query, input);
  const oldest = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
  const filters = { ...asked, from: asked.from && asked.from > oldest ? asked.from : oldest };
  const after = positionOf(filters.cursor);
  // Members, invitations and providers are for those who manage them (CR-003 B).
  const all = can(role, 'members.manage');
  const rows = take ?? filters.limit + 1;
  const found = [
    ...(await actions(tx, workspaceId, all, filters, after, rows)),
    ...(await runs(tx, workspaceId, filters, after, rows)),
    ...(await jobs(tx, workspaceId, all, filters, after, rows)),
    // AI execution is for Owners and Admins only.
    ...(all ? await runnerTasks(tx, workspaceId, filters, after, rows) : []),
  ].sort(newer);
  return { filters, found };
}

/** Which of the named records are gone, for the kinds of record that can be deleted. */
async function removedAmong(tx: Tx, workspaceId: string, entries: Entry[]): Promise<Set<string>> {
  const find: Record<string, (ids: string[]) => Promise<Array<{ id: string }>>> = {
    agent: (ids) => tx.agent.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    company: (ids) => tx.company.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    contact: (ids) => tx.contact.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    signal: (ids) => tx.signal.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    signal_source: (ids) => tx.signalSource.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    icp: (ids) => tx.icpProfile.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    list: (ids) => tx.contactList.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    preview: (ids) => tx.previewRun.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
    suppression: (ids) => tx.suppressionEntry.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } }),
  };
  const gone = new Set<string>();
  for (const [type, read] of Object.entries(find)) {
    const ids = [...new Set(entries.filter((entry) => entry.entity.type === type && z.uuid().safeParse(entry.entity.id).success).map((entry) => entry.entity.id))];
    if (!ids.length) continue;
    const there = new Set((await read(ids)).map((row) => row.id));
    for (const id of ids) if (!there.has(id)) gone.add(`${type}:${id}`);
  }
  return gone;
}

@Injectable()
export class ActivityService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role, workspace: string) => Promise<T>) {
    const workspace = uuid(workspaceId);
    // Serialized with membership changes: a demoted Admin reads no managers' events after the change (G13).
    return withLockedMembership(this.db, actor, workspace, (tx, role: Role) => fn(tx, role, workspace));
  }

  list(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, role, workspace) => {
      const { filters, found } = await collect(tx, workspace, role, input);
      const page = found.slice(0, filters.limit);
      const gone = await removedAmong(tx, workspace, page);
      return {
        items: page.map((entry) => ({ ...entry, entity: { ...entry.entity, removed: gone.has(`${entry.entity.type}:${entry.entity.id}`) } })),
        nextCursor: found.length > filters.limit ? cursorFor(page.at(-1)!) : null,
      };
    });
  }

  /** How often each kind of event happened, under the same filters and the same role visibility as the feed. */
  report(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, role, workspace) => {
      const { filters, found } = await collect(tx, workspace, role, input, EXPORT_LIMIT + 1);
      const rows = found.slice(0, EXPORT_LIMIT);
      const counts = new Map<string, number>();
      for (const entry of rows) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
      return {
        from: filters.from,
        to: filters.to ?? new Date(),
        total: rows.length,
        truncated: found.length > EXPORT_LIMIT,
        counts: [...counts].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
      };
    });
  }

  export(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, role, workspace) => {
      const { found } = await collect(tx, workspace, role, input, EXPORT_LIMIT + 1);
      await audit(tx, workspace, actor.id, 'activity.exported', 'workspace', workspace);
      const csv = toCsv(
        ['at', 'type', 'actor_id', 'record_type', 'record_id', 'status'],
        found.slice(0, EXPORT_LIMIT).map((e) => [e.at.toISOString(), e.type, e.actorId, e.entity.type, e.entity.id, e.status ?? null]),
      );
      return { csv, cutAt: found.length > EXPORT_LIMIT ? EXPORT_LIMIT : null };
    });
  }
}
