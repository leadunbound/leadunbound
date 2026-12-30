/** SF-17: agents, their lifecycle and runs. Sourcing only: nothing here contacts anyone. */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { RSS_FETCH_JOB, TED_FETCH_JOB, type Role } from '@osp/shared';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { SOURCE_SELECT, overDailyLimit, sourceView } from './source-registry.js';
import { audit, withLockedMembership } from './tenant-actions.js';

const MAX_SOURCES = 10;
const RUNS_SHOWN = 20;

const text = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max).refine((value) => !value.includes('\u0000')));
const fields = {
  name: text(100),
  objective: text(1000).nullable(),
  icpId: z.uuid().nullable(),
  intervalHours: z.int().min(1).max(168).nullable(),
  sources: z
    .array(z.strictObject({ sourceId: z.uuid(), query: text(1000).optional() }))
    .max(MAX_SOURCES)
    .refine((list) => new Set(list.map((entry) => entry.sourceId)).size === list.length),
};
const createInput = z.strictObject(fields).partial().required({ name: true });
const changeInput = z
  .strictObject(fields)
  .partial()
  .refine((input) => Object.keys(input).length > 0);
const resumeInput = z.strictObject({ acknowledge: z.boolean().optional() });

async function findAgent(tx: Tx, workspaceId: string, id: string) {
  const agent = await tx.agent.findUnique({ where: { workspaceId_id: { workspaceId, id } } });
  if (!agent) throw notFound();
  return agent;
}
type Agent = Awaited<ReturnType<typeof findAgent>>;

/** Running an agent makes requests to a third party, as a source fetch does (PG-08). */
const requireManager = (role: Role) => requirePermission(role, 'workspace.update');

type Fetch = { sourceId: string; kind: 'rss' } | { sourceId: string; kind: 'ted'; query: string };

/**
 * The agent's sources with their state, what can be fetched now, and why nothing can be. Checked before every
 * run and resume: completeness, each source's gate and the daily limit.
 */
async function readiness(tx: Tx, workspaceId: string, agent: Agent, config: ApiConfig) {
  const links = await tx.agentSource.findMany({ where: { workspaceId, agentId: agent.id }, select: { sourceId: true, query: true }, orderBy: { sourceId: 'asc' } });
  const rows = await tx.signalSource.findMany({ where: { workspaceId, id: { in: links.map((link) => link.sourceId) } }, select: SOURCE_SELECT });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const sources = [];
  for (const link of links) sources.push({ sourceId: link.sourceId, query: link.query, source: await sourceView(tx, workspaceId, byId.get(link.sourceId)!, config) });

  const fetching = sources.filter((entry) => entry.source.kind === 'ted' || entry.source.kind === 'rss');
  // A TED source is searched and needs a query; a feed is read whole.
  const asked = fetching.filter((entry) => entry.source.kind === 'rss' || entry.query !== null);
  const fetchable: Fetch[] = asked
    .filter((entry) => entry.source.blockedReason === null)
    .map((entry) => (entry.source.kind === 'rss' ? { sourceId: entry.sourceId, kind: 'rss' } : { sourceId: entry.sourceId, kind: 'ted', query: entry.query! }));
  const blockedReason = !agent.icpId
    ? 'no_icp'
    : !sources.length
      ? 'no_sources'
      : !fetching.length
        ? 'no_fetchable_source'
        : !asked.length
          ? 'no_query'
          : !fetchable.length
            ? asked[0]!.source.blockedReason!
            : (await overDailyLimit(tx, workspaceId, fetchable.length))
              ? 'daily_limit_reached'
              : null;
  return { sources, fetchable, blockedReason };
}

const blocked = (reason: string) => new ApiError(409, reason, 'The agent cannot run: see its blocked reason');

async function agentView(tx: Tx, workspaceId: string, agent: Agent, config: ApiConfig) {
  const { sources, blockedReason } = await readiness(tx, workspaceId, agent, config);
  const icp = agent.icpId ? await tx.icpProfile.findFirst({ where: { workspaceId, id: agent.icpId }, select: { id: true, name: true } }) : null;
  const [campaign] = await tx.$queryRaw<{ state: string }[]>`SELECT state FROM campaigns WHERE workspace_id=${workspaceId}::uuid AND agent_id=${agent.id}::uuid`;
  return {
    id: agent.id,
    name: agent.name,
    campaignState: campaign?.state ?? null,
    objective: agent.objective,
    icp,
    status: agent.status,
    intervalHours: agent.intervalHours,
    nextRun: agent.intervalHours === null ? 'manual only' : agent.status === 'running' ? agent.nextRunAt : null,
    lastSuccessAt: agent.lastSuccessAt,
    lastError: agent.error ? { code: agent.error, at: agent.errorAt } : null,
    blockedReason,
    sources: sources.map(({ sourceId, query, source }) => ({
      sourceId,
      query,
      name: source.name,
      kind: source.kind,
      blockedReason: source.blockedReason,
      lastRun: source.lastRun && { status: source.lastRun.status, error: source.lastRun.error, at: source.lastRun.at },
      lastSuccessAt: source.lastSuccessAt,
    })),
  };
}

async function runsOf(tx: Tx, workspaceId: string, agentId: string) {
  const runs = await tx.agentRun.findMany({ where: { workspaceId, agentId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: RUNS_SHOWN });
  const jobs = await tx.job.findMany({
    where: { workspaceId, agentRunId: { in: runs.map((run) => run.id) } },
    select: { agentRunId: true, status: true, error: true, result: true, input: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return runs.map(({ id, trigger, status, error, createdAt, startedAt, finishedAt }) => ({
    id,
    trigger,
    status,
    error,
    createdAt,
    startedAt,
    finishedAt,
    fetches: jobs
      .filter((job) => job.agentRunId === id)
      .map((job) => ({ sourceId: (job.input as { sourceId: string }).sourceId, status: job.status, error: job.error, result: job.result })),
  }));
}

/** One run with a fetch for each given source, queued through the outbox. The caller holds the workspace lock. */
async function queueRun(tx: Tx, workspaceId: string, agentId: string, actor: Actor, trigger: 'manual' | 'resume', fetches: Fetch[]) {
  const run = await tx.agentRun.create({ data: { workspaceId, agentId, trigger }, select: { id: true } });
  for (const fetch of fetches) {
    const { sourceId } = fetch;
    const [type, input] = fetch.kind === 'rss' ? [RSS_FETCH_JOB, { sourceId }] : [TED_FETCH_JOB, { sourceId, query: fetch.query, page: 1 }];
    const job = await tx.job.create({
      data: { workspaceId, type, idempotencyKey: randomUUID(), createdById: actor.id, input, agentRunId: run.id },
      select: { id: true },
    });
    await tx.jobOutbox.create({ data: { jobId: job.id, workspaceId } });
  }
}

/** What the last run did not finish: completed fetches are not repeated. */
async function unfinished(tx: Tx, workspaceId: string, agentId: string): Promise<Set<string>> {
  const last = await tx.agentRun.findFirst({ where: { workspaceId, agentId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, status: true } });
  if (!last || !['failed', 'cancelled'].includes(last.status)) return new Set();
  const jobs = await tx.job.findMany({ where: { workspaceId, agentRunId: last.id, status: { not: 'succeeded' } }, select: { input: true } });
  return new Set(jobs.map((job) => (job.input as { sourceId: string }).sourceId));
}

const nextRunAt = (intervalHours: number | null) => (intervalHours === null ? null : new Date(Date.now() + intervalHours * 3_600_000));

@Injectable()
export class AgentsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  private read<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, fn);
  }

  /** Every write holds the workspace lock, which a fetch also takes before it stores anything. */
  private write<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, (tx, role) => {
      requirePermission(role, 'agents.configure');
      return fn(tx, role);
    });
  }

  private async view(tx: Tx, workspaceId: string, id: string) {
    return agentView(tx, workspaceId, await findAgent(tx, workspaceId, id), this.config);
  }

  list(actor: Actor, workspaceId: string) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => {
      const agents = await tx.agent.findMany({ where: { workspaceId: workspace }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const items = [];
      for (const agent of agents) items.push(await agentView(tx, workspace, agent, this.config));
      return { items };
    });
  }

  get(actor: Actor, workspaceId: string, agentId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.read(actor, workspace, async (tx) => {
      // Runs before the agent: a run can end between the two reads, and each statement sees what is committed by
      // then. In this order the agent is never older than its runs, so an ended run is not shown beside a status
      // from before it ended.
      const runs = await runsOf(tx, workspace, id);
      return { ...(await this.view(tx, workspace, id)), runs };
    });
  }

  /** The ICP and sources must be this workspace's; a search query belongs only to a source that is searched. */
  private async setSources(tx: Tx, workspaceId: string, agentId: string, sources: Array<{ sourceId: string; query?: string }>) {
    const rows = await tx.signalSource.findMany({ where: { workspaceId, id: { in: sources.map((entry) => entry.sourceId) } }, select: { id: true, kind: true } });
    const kinds = new Map(rows.map((row) => [row.id, row.kind]));
    for (const entry of sources) {
      if (!kinds.has(entry.sourceId)) throw notFound();
      if (entry.query !== undefined && kinds.get(entry.sourceId) !== 'ted') throw new ApiError(422, 'validation_failed', 'Invalid fields: sources');
    }
    await tx.agentSource.deleteMany({ where: { workspaceId, agentId } });
    if (sources.length) await tx.agentSource.createMany({ data: sources.map((entry) => ({ workspaceId, agentId, ...entry })) });
  }

  private async checkIcp(tx: Tx, workspaceId: string, icpId: string | null | undefined) {
    if (icpId && !(await tx.icpProfile.findFirst({ where: { workspaceId, id: icpId }, select: { id: true } }))) throw notFound();
  }

  create(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return this.write(actor, workspace, async (tx) => {
      const { sources, ...input } = parse(createInput, body);
      await this.checkIcp(tx, workspace, input.icpId);
      const agent = await tx.agent.create({ data: { workspaceId: workspace, ...input }, select: { id: true } });
      if (sources) await this.setSources(tx, workspace, agent.id, sources);
      await audit(tx, workspace, actor.id, 'agent.created', 'agent', agent.id);
      return this.view(tx, workspace, agent.id);
    });
  }

  change(actor: Actor, workspaceId: string, agentId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.write(actor, workspace, async (tx, role) => {
      const { sources, ...input } = parse(changeInput, body);
      const agent = await findAgent(tx, workspace, id);
      if (agent.status === 'running') throw new ApiError(409, 'agent_running', 'Pause the agent to change it');
      // A draft is anyone's to finish. What has run is changed by those who may run it.
      if (agent.status !== 'draft') requireManager(role);
      await this.checkIcp(tx, workspace, input.icpId);
      if (Object.keys(input).length) await tx.agent.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: input, select: { id: true } });
      if (sources) await this.setSources(tx, workspace, id, sources);
      await audit(tx, workspace, actor.id, 'agent.updated', 'agent', id);
      return this.view(tx, workspace, id);
    });
  }

  run(actor: Actor, workspaceId: string, agentId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.write(actor, workspace, async (tx, role) => {
      requireManager(role);
      const agent = await findAgent(tx, workspace, id);
      if (!['draft', 'running'].includes(agent.status)) throw new ApiError(409, 'resume_required', 'Resume the agent instead');
      if (await tx.agentRun.findFirst({ where: { workspaceId: workspace, agentId: id, status: { in: ['queued', 'running'] } }, select: { id: true } })) {
        throw new ApiError(409, 'run_in_progress', 'A run is already in progress');
      }
      const ready = await readiness(tx, workspace, agent, this.config);
      if (ready.blockedReason) throw blocked(ready.blockedReason);
      await tx.agent.update({
        where: { workspaceId_id: { workspaceId: workspace, id } },
        data: {
          status: 'running',
          activatedById: actor.id,
          // A run by hand does not move a schedule that is already going.
          nextRunAt: agent.status === 'running' ? agent.nextRunAt : nextRunAt(agent.intervalHours),
        },
        select: { id: true },
      });
      await queueRun(tx, workspace, id, actor, 'manual', ready.fetchable);
      await audit(tx, workspace, actor.id, 'agent.run_requested', 'agent', id);
      return this.view(tx, workspace, id);
    });
  }

  pause(actor: Actor, workspaceId: string, agentId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.write(actor, workspace, async (tx) => {
      const agent = await findAgent(tx, workspace, id);
      if (agent.status !== 'running') throw new ApiError(409, 'not_running', 'Only a running agent can be paused');
      await tx.agentRun.updateMany({
        where: { workspaceId: workspace, agentId: id, status: { in: ['queued', 'running'] } },
        data: { status: 'cancelled', finishedAt: new Date() },
      });
      await tx.agent.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { status: 'paused', nextRunAt: null }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'agent.paused', 'agent', id);
      return this.view(tx, workspace, id);
    });
  }

  resume(actor: Actor, workspaceId: string, agentId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.write(actor, workspace, async (tx, role) => {
      requireManager(role);
      const { acknowledge } = parse(resumeInput, body ?? {});
      const agent = await findAgent(tx, workspace, id);
      if (!['paused', 'failed'].includes(agent.status)) throw new ApiError(409, 'not_resumable', 'Only a paused or failed agent can be resumed');
      if (agent.status === 'failed' && !acknowledge) {
        throw new ApiError(409, 'acknowledgement_required', `The agent failed: ${agent.error}. Send acknowledge true to resume`);
      }
      const ready = await readiness(tx, workspace, agent, this.config);
      if (ready.blockedReason) throw blocked(ready.blockedReason);
      const left = await unfinished(tx, workspace, id);
      const fetches = ready.fetchable.filter((entry) => left.has(entry.sourceId));
      // Unfinished work whose source cannot be fetched now is not silently dropped.
      const stuck = ready.sources.find((entry) => left.has(entry.sourceId) && entry.source.blockedReason);
      if (!fetches.length && stuck) throw blocked(stuck.source.blockedReason!);
      await tx.agent.update({
        where: { workspaceId_id: { workspaceId: workspace, id } },
        data: { status: 'running', activatedById: actor.id, error: null, errorAt: null, nextRunAt: nextRunAt(agent.intervalHours) },
        select: { id: true },
      });
      if (fetches.length) await queueRun(tx, workspace, id, actor, 'resume', fetches);
      await audit(tx, workspace, actor.id, 'agent.resumed', 'agent', id);
      return this.view(tx, workspace, id);
    });
  }
}
