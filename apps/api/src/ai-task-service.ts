import { missingCapabilities, type ProviderKind } from '@osp/ai-gateway';
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma, type PrismaClient, type Tx } from '@osp/database';
import { AI_TASKS, evidenceListSchema, redactSecrets } from '@osp/shared';
import { ApiError, DB, notFound, parse, uuid, type Actor } from './http.js';
import { withManager } from './tenant-actions.js';

const DAY_MS = 86_400_000;
/** ADR-031 D5 and the approved retention periods, for a workspace without a settings row. */
const DEFAULTS = { dailyRequests: 500, noHistory: false, outputRetentionDays: 7, metadataRetentionDays: 30 };

/** PostgreSQL cannot store a NUL character in jsonb. */
const storable = (value: string) => !value.includes('\u0000');
const taskInput = z.strictObject({
  task: z.enum(AI_TASKS),
  instructions: z.string().min(1).max(8_000).refine(storable),
  evidence: evidenceListSchema.refine((items) => items.every((item) => storable(item.text))),
});
/** A task is routed only to an adapter with the capabilities it needs (AI_PROVIDERS.md). */
export function requireCapabilities(kind: string): void {
  // A runner declares its capabilities when it pairs; an adapter is only enabled, as a provider, if they suffice.
  if (kind !== 'runner' && missingCapabilities(kind as ProviderKind).length) {
    throw new ApiError(409, 'capability_missing', 'This provider\'s adapter lacks a capability the task needs');
  }
}

/** The route of the workspace default. It is not a task and cannot be enqueued. */
export const DEFAULT_ROUTE = 'default';
const creationInput = z.strictObject({ idempotencyKey: z.uuid() });
const FINISHED: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);

const settingsOf = async (tx: Tx, workspaceId: string) => (await tx.aiSettings.findUnique({ where: { workspaceId } })) ?? DEFAULTS;
const older = (since: Date | null, days: number) => since !== null && since.getTime() + days * DAY_MS <= Date.now();

/** A task past its metadata period is gone, whether or not the expiry run has removed it yet. */
async function findTask(tx: Tx, workspaceId: string, taskId: string) {
  const task = await tx.aiTask.findUnique({ where: { id_workspaceId: { id: taskId, workspaceId } } });
  const settings = await settingsOf(tx, workspaceId);
  if (!task || older(task.completedAt, settings.metadataRetentionDays)) throw notFound();
  return { task, settings };
}

async function outputOf(tx: Tx, taskId: string, completedAt: Date | null, retentionDays: number) {
  if (older(completedAt, retentionDays)) return null;
  const payload = await tx.aiTaskPayload.findUnique({ where: { taskId_kind: { taskId, kind: 'output' } } });
  return payload?.content ?? null;
}

type Task = Awaited<ReturnType<typeof findTask>>['task'];

/** A finished task's output, for accepting a proposal. A no-history one is handed over once and not reused. */
export async function proposalOf(tx: Tx, workspaceId: string, taskId: string) {
  const { task, settings } = await findTask(tx, workspaceId, taskId);
  const readable = task.state === 'succeeded' && !task.noHistory;
  const output = readable ? await outputOf(tx, taskId, task.completedAt, settings.outputRetentionDays) : null;
  return { task: task.task, idempotencyKey: task.idempotencyKey, output };
}

/** Why a queued runner task waits: its runner has not asked for work lately. */
async function blockedBy(tx: Tx, task: Task): Promise<'runner_offline' | null> {
  if (task.providerKind !== 'runner' || task.state !== 'queued') return null;
  const adapter = await tx.runnerAdapter.findFirst({ where: { workspaceId: task.workspaceId, providerId: task.providerId }, select: { runnerId: true } });
  const runner = adapter && (await tx.runner.findFirst({ where: { workspaceId: task.workspaceId, id: adapter.runnerId }, select: { lastSeenAt: true } }));
  return runner?.lastSeenAt && Date.now() - runner.lastSeenAt.getTime() < 60_000 ? null : 'runner_offline';
}

const view = (task: Task, output: Prisma.JsonValue | null, blocked: 'runner_offline' | null = null) => ({
  id: task.id,
  blocked,
  task: task.task,
  state: task.state,
  error: task.errorCode,
  cancelRequested: task.cancelRequested,
  providerKind: task.providerKind,
  model: task.model,
  noHistory: task.noHistory,
  createdAt: task.createdAt,
  completedAt: task.completedAt,
  requestId: task.requestId,
  // No adapter receives a reliable cost, so it is unknown (ADR-031 D4).
  usage: { label: task.usageLabel, inputTokens: task.inputTokens, outputTokens: task.outputTokens, cost: null },
  output,
});

/** AI execution is for Owners and Admins only. Every call takes the workspace lock first, reads included (G13). */
@Injectable()
export class AiTaskService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, workspaceId, 'credentials.manage', fn);
  }

  /**
   * A task runs on its own route, else on the workspace default. There is no fallback: a route that
   * cannot run fails the request.
   */
  enqueue(actor: Actor, id: string, idempotencyKey: unknown, body: unknown) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, (tx) => this.enqueueIn(tx, workspaceId, actor, idempotencyKey, body));
  }

  /** As `enqueue`, inside the caller's locked transaction, so what refers to the task is written with it. */
  enqueueIn(tx: Tx, workspaceId: string, actor: Actor, idempotencyKey: unknown, body: unknown) {
    const input = parse(taskInput, body);
    return this.add(tx, workspaceId, actor, idempotencyKey, input, async () => {
      const routes = await tx.aiTaskRoute.findMany({ where: { workspaceId, task: { in: [input.task, DEFAULT_ROUTE] } } });
      const route = routes.find(({ task }) => task === input.task) ?? routes[0];
      if (!route) throw new ApiError(409, 'no_route', 'No provider and model are set for this task');
      return { providerId: route.providerId, model: route.model };
    });
  }

  /** The synthetic connection test of one provider, inside the caller's locked transaction. */
  addTest(tx: Tx, workspaceId: string, actor: Actor, idempotencyKey: unknown, providerId: string, model: string) {
    const input = { task: 'syntheticTest' as const, instructions: 'Connection test. Set status to "ok" and echo to "synthetic".', evidence: [] };
    return this.add(tx, workspaceId, actor, idempotencyKey, input, async () => ({ providerId, model }), [providerId, model]);
  }

  private async add(
    tx: Tx,
    workspaceId: string,
    actor: Actor,
    idempotencyKey: unknown,
    raw: z.infer<typeof taskInput>,
    target: () => Promise<{ providerId: string; model: string }>,
    fixedTarget: string[] = [],
  ) {
    const input = redactSecrets(raw);
    const key = parse(creationInput, { idempotencyKey }).idempotencyKey.toLowerCase();
    const requestHash = createHash('sha256').update(JSON.stringify([input, ...fixedTarget])).digest('hex');
    const existing = await tx.aiTask.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey: key } } });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was used for a different task');
      }
      return { id: existing.id, state: existing.state };
    }

    const { providerId, model } = await target();
    const provider = await tx.aiProvider.findUniqueOrThrow({ where: { workspaceId_id: { workspaceId, id: providerId } } });
    if (!provider.enabled) throw new ApiError(409, 'provider_disabled', 'The provider for this task is not enabled');
    requireCapabilities(provider.kind);

    const settings = await settingsOf(tx, workspaceId);
    const today = new Date(new Date().setUTCHours(0, 0, 0, 0));
    if ((await tx.aiTask.count({ where: { workspaceId, createdAt: { gte: today } } })) >= settings.dailyRequests) {
      throw new ApiError(429, 'limit_reached', 'The daily AI request limit of this workspace is used up');
    }

    const taskId = randomUUID();
    await tx.aiTask.create({
      data: {
        id: taskId,
        workspaceId,
        task: input.task,
        idempotencyKey: key,
        requestHash,
        providerId: provider.id,
        providerKind: provider.kind,
        model,
        noHistory: settings.noHistory,
        createdById: actor.id,
      },
      select: { id: true },
    });
    const content = { instructions: input.instructions, evidence: input.evidence.map(({ id: evidenceId, text }) => ({ id: evidenceId, text })) };
    await tx.aiTaskPayload.createMany({ data: [{ taskId, workspaceId, kind: 'input', content }] });
    // The worker hears only of its own tasks; a runner asks for its work.
    if (provider.kind !== 'runner') await tx.aiTaskOutbox.createMany({ data: [{ taskId, workspaceId }] });
    return { id: taskId, state: 'queued' };
  }

  read(actor: Actor, id: string, rawTaskId: string) {
    const workspaceId = uuid(id);
    const taskId = uuid(rawTaskId);
    return this.locked(actor, workspaceId, async (tx) => {
      const { task, settings } = await findTask(tx, workspaceId, taskId);
      // A no-history output is handed over once, by takeOutput.
      return view(task, task.noHistory ? null : await outputOf(tx, taskId, task.completedAt, settings.outputRetentionDays), await blockedBy(tx, task));
    });
  }

  takeOutput(actor: Actor, id: string, rawTaskId: string) {
    const workspaceId = uuid(id);
    const taskId = uuid(rawTaskId);
    return this.locked(actor, workspaceId, async (tx) => {
      const { task, settings } = await findTask(tx, workspaceId, taskId);
      const output = task.noHistory ? await outputOf(tx, taskId, task.completedAt, settings.outputRetentionDays) : null;
      if (output === null) throw notFound();
      await tx.aiTaskPayload.deleteMany({ where: { taskId, kind: 'output' } });
      return { output };
    });
  }

  cancel(actor: Actor, id: string, rawTaskId: string) {
    const workspaceId = uuid(id);
    const taskId = uuid(rawTaskId);
    return this.locked(actor, workspaceId, async (tx) => {
      const { task } = await findTask(tx, workspaceId, taskId);
      if (!FINISHED.has(task.state)) await this.stop(tx, task);
      const { task: now } = await findTask(tx, workspaceId, taskId);
      return { id: now.id, state: now.state, cancelRequested: now.cancelRequested };
    });
  }

  /** Content goes at once; the metadata stays until its own expiry. */
  async deleteContent(actor: Actor, id: string, rawTaskId: string): Promise<void> {
    const workspaceId = uuid(id);
    const taskId = uuid(rawTaskId);
    await this.locked(actor, workspaceId, async (tx) => {
      const { task } = await findTask(tx, workspaceId, taskId);
      await tx.aiTask.updateMany({ where: { id: taskId }, data: { contentDeleted: true } });
      if (!FINISHED.has(task.state)) await this.stop(tx, task);
      await tx.aiTaskPayload.deleteMany({ where: { taskId } });
    });
  }

  private async stop(tx: Tx, task: Task): Promise<void> {
    // A worker claims under the same workspace lock, so the state read above still holds.
    await tx.aiTask.updateMany({
      where: { id: task.id },
      data: task.state === 'queued' ? { state: 'cancelled', cancelRequested: true, completedAt: new Date() } : { cancelRequested: true },
    });
  }
}
