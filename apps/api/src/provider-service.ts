import { createHash, randomUUID, type KeyObject } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type PrismaClient, type Tx } from '@osp/database';
import { AI_TASKS, REAL_CREDENTIALS_PERMITTED } from '@osp/shared';
import { sealCredential } from '@osp/shared/credential-envelope';
import { ENDPOINTS, destinationOf, type Endpoints } from './ai-destinations.js';
import { AiTaskService, DEFAULT_ROUTE, requireCapabilities } from './ai-task-service.js';
import { ApiError, DB, notFound, parse, uuid, type Actor } from './http.js';
import { audit, withManager } from './tenant-actions.js';

export const CREDENTIAL_KEY = Symbol('credential-key');

const KINDS = ['openai', 'anthropic', 'openrouter', 'xai', 'ollama', 'openai_compatible'] as const;
const HOST_AUTHENTICATED: ReadonlySet<string> = new Set(['ollama']);
const KEY_OPTIONAL: ReadonlySet<string> = new Set(['ollama', 'openai_compatible']);
const HINT_MINIMUM_LENGTH = 16;

const MAX_EXPECTED_VERSION = 2_147_483_646;

const version = z.number().int().min(0).max(MAX_EXPECTED_VERSION);
const displayName = z.string().trim().min(1).max(100);
const endpointName = z.string().regex(/^[a-z0-9_-]{1,64}$/);
const providerInput = z.strictObject({ kind: z.enum(KINDS), displayName, endpointName: endpointName.optional() });
const changeInput = z.strictObject({
  displayName: displayName.optional(),
  endpointName: endpointName.optional(),
  enabled: z.boolean().optional(),
  acknowledgeDestination: z.enum(['local', 'remote']).optional(),
});
const model = z.string().regex(/^[A-Za-z0-9_.:/@-]{1,200}$/);
const testInput = z.strictObject({ model });
const routeInput = z.strictObject({ providerId: z.uuid(), model });
const routeName = z.enum([...AI_TASKS, DEFAULT_ROUTE]);
const range = (min: number, max: number) => z.int().min(min).max(max);
/** The ranges the database also enforces. */
const settingsInput = z
  .strictObject({
    localOnly: z.boolean(),
    dailyRequests: range(0, 2_147_483_647),
    dailyTokens: range(0, 2_147_483_647),
    concurrency: range(1, 100),
    inputRetentionDays: range(1, 30),
    outputRetentionDays: range(1, 30),
    metadataRetentionDays: range(7, 90),
    usageRetentionDays: range(30, 365),
    noHistory: z.boolean(),
  })
  .partial()
  .refine((input) => Object.keys(input).length > 0);
/** As the database defaults them, for a workspace that has set nothing. */
const DEFAULT_SETTINGS = {
  localOnly: true,
  dailyRequests: 500,
  dailyTokens: 1_000_000,
  concurrency: 2,
  inputRetentionDays: 7,
  outputRetentionDays: 7,
  metadataRetentionDays: 30,
  usageRetentionDays: 90,
  noHistory: false,
};

async function settingsOf(tx: Tx, workspaceId: string): Promise<typeof DEFAULT_SETTINGS> {
  const select = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((name) => [name, true])) as Record<keyof typeof DEFAULT_SETTINGS, true>;
  return (await tx.aiSettings.findUnique({ where: { workspaceId }, select })) ?? DEFAULT_SETTINGS;
}
const credentialInput = z.strictObject({ apiKey: z.string().regex(/^[\x21-\x7e]{1,4096}$/), version });
const revocationInput = z.strictObject({ version: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(version) });
const creationInput = z.strictObject({ idempotencyKey: z.uuid() });

function providerIdFor(workspaceId: string, idempotencyKey: string): string {
  const hex = createHash('sha256').update(JSON.stringify([workspaceId, idempotencyKey.toLowerCase()])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function findProvider(tx: Tx, workspaceId: string, providerId: string) {
  const provider = await tx.aiProvider.findUnique({ where: { workspaceId_id: { workspaceId, id: providerId } } });
  if (!provider || provider.retiredAt) throw notFound();
  return provider;
}

type Provider = Awaited<ReturnType<typeof findProvider>>;

/** A runner's provider has no key or endpoint of its own to change. */
function ownSettings(provider: Provider): Provider {
  if (provider.kind === 'runner') throw new ApiError(409, 'managed_by_runner', 'This provider is managed with its runner');
  return provider;
}

function requireVersion(current: number, expected: number): void {
  if (current !== expected) throw new ApiError(409, 'stale_version', `The provider is at version ${current}`);
}

@Injectable()
export class ProvidersService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CREDENTIAL_KEY) private readonly credentialKey: KeyObject | null,
    @Inject(ENDPOINTS) private readonly endpoints: Endpoints,
    @Inject(AiTaskService) private readonly tasks: AiTaskService,
  ) {}

  /** Everything here is for Owners and Admins and takes the workspace lock first, reads included (G13). */
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, workspaceId, 'credentials.manage', fn);
  }

  private checkEndpoint(kind: string, name: string): void {
    if (!destinationOf({ kind, endpointName: name }, this.endpoints)) {
      throw new ApiError(422, 'validation_failed', 'Invalid fields: endpointName');
    }
  }

  private async view(tx: Tx, provider: Provider) {
    const { workspaceId, id: providerId } = provider;
    // A runner's adapter sends the prompt to whatever its CLI talks to: always external, and managed with the runner.
    const runner = provider.kind === 'runner';
    const destination = runner ? { location: 'remote' as const, baseUrl: '' } : destinationOf(provider, this.endpoints);
    const key = await tx.aiCredential.findUnique({
      where: { workspaceId_providerId: { workspaceId, providerId } },
      select: { hint: true, createdAt: true },
    });
    const last = await tx.aiTask.findFirst({
      where: {
        workspaceId,
        providerId,
        task: 'syntheticTest',
        completedAt: { not: null },
        // A test refused at claim never started; it counts from when it was asked for.
        ...(provider.connectionChangedAt
          ? { OR: [{ startedAt: { gt: provider.connectionChangedAt } }, { startedAt: null, createdAt: { gt: provider.connectionChangedAt } }] }
          : {}),
      },
      orderBy: { completedAt: 'desc' },
      select: { id: true, state: true, errorCode: true, completedAt: true },
    });
    const usable = destination !== null && (runner || key !== null || KEY_OPTIONAL.has(provider.kind));
    const status = !usable ? 'not_configured' : !last ? 'untested' : last.state === 'succeeded' ? 'connected' : 'failed';
    return {
      id: providerId,
      kind: provider.kind,
      displayName: provider.displayName,
      endpointName: provider.endpointName,
      enabled: provider.enabled,
      version: provider.credentialVersion,
      destination: destination && { location: destination.location, acknowledged: runner || provider.destinationAcknowledged === destination.baseUrl },
      key: key && { lastFour: key.hint, createdAt: key.createdAt },
      status,
      failure: status === 'failed' ? (last!.errorCode ?? last!.state) : null,
      lastTestAt: last?.completedAt ?? null,
      lastTestId: last?.id ?? null,
      /** Why it cannot be enabled whatever is acknowledged; `checkEnabling` enforces it. */
      blockedBy: runner
        ? null
        : !destination
        ? 'not_configured'
        : !REAL_CREDENTIALS_PERMITTED && destination.location === 'remote' && (key !== null || !KEY_OPTIONAL.has(provider.kind))
          ? 'real_credentials_prohibited'
          : null,
      /** Null means "not validated live" (ADR-031 D6). */
      validatedLiveAt: provider.validatedLiveAt,
    };
  }

  list(actor: Actor, id: string) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, async (tx) => {
      const providers = await tx.aiProvider.findMany({ where: { workspaceId, retiredAt: null }, orderBy: { createdAt: 'asc' } });
      const items = [];
      for (const provider of providers) items.push(await this.view(tx, provider));
      const endpoints = [...this.endpoints].map(([name, { kind, location }]) => ({ name, kind, location }));
      const settings = await tx.aiSettings.findUnique({ where: { workspaceId } });
      return { items, endpoints, localOnly: settings?.localOnly ?? true };
    });
  }

  /** The gates of AI_PROVIDERS.md that are not already met by the code itself. */
  private async checkEnabling(tx: Tx, provider: Provider, endpoint: string | null, acknowledged: string | null): Promise<void> {
    const destination = destinationOf({ kind: provider.kind, endpointName: endpoint }, this.endpoints);
    if (!destination) throw new ApiError(409, 'not_configured', 'This provider has no approved destination');
    const keys = await tx.aiCredential.count({ where: { workspaceId: provider.workspaceId, providerId: provider.id } });
    if (!keys && !KEY_OPTIONAL.has(provider.kind)) throw new ApiError(409, 'key_required', 'Set a key for this provider first');
    if (keys && destination.location === 'remote' && !REAL_CREDENTIALS_PERMITTED) {
      throw new ApiError(409, 'real_credentials_prohibited', 'Real provider keys are not permitted yet, so this provider cannot be enabled');
    }
    if (acknowledged !== destination.baseUrl) {
      throw new ApiError(409, 'destination_not_acknowledged', 'Acknowledge where this provider sends data first');
    }
  }

  change(actor: Actor, id: string, rawProviderId: string, body: unknown) {
    const workspaceId = uuid(id);
    const providerId = uuid(rawProviderId);
    return this.locked(actor, workspaceId, async (tx) => {
      const input = parse(changeInput, body);
      const provider = ownSettings(await findProvider(tx, workspaceId, providerId));
      const endpoint = input.endpointName ?? provider.endpointName;
      const moved = endpoint !== provider.endpointName;
      if (moved) {
        this.checkEndpoint(provider.kind, endpoint!);
        // A stored key is never carried to another destination.
        if (await tx.aiCredential.count({ where: { workspaceId, providerId } })) {
          throw new ApiError(409, 'key_stored', 'Revoke the key before changing the endpoint');
        }
      }
      let acknowledged = provider.destinationAcknowledged;
      if (input.acknowledgeDestination) {
        const destination = destinationOf({ kind: provider.kind, endpointName: endpoint }, this.endpoints);
        if (destination?.location !== input.acknowledgeDestination) {
          throw new ApiError(409, 'destination_changed', 'The destination is not the one acknowledged');
        }
        acknowledged = destination.baseUrl;
      }
      const enabled = input.enabled ?? (moved ? false : provider.enabled);
      // A moved provider that stays on has a new destination, so the gates apply to it afresh.
      if (enabled && (!provider.enabled || moved)) await this.checkEnabling(tx, provider, endpoint, acknowledged);

      const updated = await tx.aiProvider.update({
        where: { workspaceId_id: { workspaceId, id: providerId } },
        data: {
          displayName: input.displayName ?? provider.displayName,
          ...(moved ? { endpointName: endpoint } : {}),
          destinationAcknowledged: acknowledged,
          enabled,
        },
      });
      const renamed = updated.displayName !== provider.displayName;
      if (renamed || moved || acknowledged !== provider.destinationAcknowledged) {
        await audit(tx, workspaceId, actor.id, 'ai_provider.updated', 'ai_provider', providerId);
      }
      if (enabled !== provider.enabled) {
        await audit(tx, workspaceId, actor.id, enabled ? 'ai_provider.enabled' : 'ai_provider.disabled', 'ai_provider', providerId);
      }
      return this.view(tx, updated);
    });
  }

  /** The key and routes are deleted; the row stays as history. Nothing is rerouted. */
  async retire(actor: Actor, id: string, rawProviderId: string): Promise<void> {
    const workspaceId = uuid(id);
    const providerId = uuid(rawProviderId);
    await this.locked(actor, workspaceId, async (tx) => {
      const provider = ownSettings(await findProvider(tx, workspaceId, providerId));
      const keys = await tx.aiCredential.deleteMany({ where: { workspaceId, providerId } });
      const routes = await tx.aiTaskRoute.findMany({ where: { workspaceId, providerId }, select: { task: true } });
      await tx.aiTaskRoute.deleteMany({ where: { workspaceId, providerId } });
      await tx.aiProvider.update({
        where: { workspaceId_id: { workspaceId, id: providerId } },
        data: { enabled: false, validatedLiveAt: null, retiredAt: new Date(), credentialVersion: provider.credentialVersion + 1 },
        select: { id: true },
      });
      if (keys.count) await audit(tx, workspaceId, actor.id, 'ai_credential.revoked', 'ai_provider', providerId);
      for (const { task } of routes) await audit(tx, workspaceId, actor.id, 'ai_route.changed', 'ai_route', task);
      await audit(tx, workspaceId, actor.id, 'ai_provider.retired', 'ai_provider', providerId);
    });
  }

  /** The worker makes the call; the browser polls the task. */
  test(actor: Actor, id: string, rawProviderId: string, idempotencyKey: unknown, body: unknown) {
    const workspaceId = uuid(id);
    const providerId = uuid(rawProviderId);
    return this.locked(actor, workspaceId, async (tx) => {
      const input = parse(testInput, body);
      const provider = await findProvider(tx, workspaceId, providerId);
      if (provider.enabled && provider.kind !== 'runner') await this.checkEnabling(tx, provider, provider.endpointName, provider.destinationAcknowledged);
      return this.tasks.addTest(tx, workspaceId, actor, idempotencyKey, providerId, input.model);
    });
  }

  routes(actor: Actor, id: string) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, async (tx) => ({
      items: await tx.aiTaskRoute.findMany({ where: { workspaceId }, orderBy: { task: 'asc' }, select: { task: true, providerId: true, model: true } }),
    }));
  }

  setRoute(actor: Actor, id: string, rawTask: string, body: unknown) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, async (tx) => {
      const task = parse(routeName, rawTask);
      const input = parse(routeInput, body);
      const provider = await findProvider(tx, workspaceId, input.providerId.toLowerCase());
      requireCapabilities(provider.kind);
      const data = { providerId: provider.id, model: input.model };
      await tx.aiTaskRoute.upsert({ where: { workspaceId_task: { workspaceId, task } }, create: { workspaceId, task, ...data }, update: data });
      await audit(tx, workspaceId, actor.id, 'ai_route.changed', 'ai_route', task);
      return { task, ...data };
    });
  }

  async removeRoute(actor: Actor, id: string, rawTask: string): Promise<void> {
    const workspaceId = uuid(id);
    await this.locked(actor, workspaceId, async (tx) => {
      const task = parse(routeName, rawTask);
      const removed = await tx.aiTaskRoute.deleteMany({ where: { workspaceId, task } });
      if (!removed.count) throw notFound();
      await audit(tx, workspaceId, actor.id, 'ai_route.changed', 'ai_route', task);
    });
  }

  settings(actor: Actor, id: string) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, (tx) => settingsOf(tx, workspaceId));
  }

  /** Changes what is named and nothing else. A shorter retention period applies at the next expiry run. */
  changeSettings(actor: Actor, id: string, body: unknown) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, async (tx) => {
      const input = parse(settingsInput, body);
      const next = { ...(await settingsOf(tx, workspaceId)), ...input };
      if (next.metadataRetentionDays < Math.max(next.inputRetentionDays, next.outputRetentionDays)) {
        throw new ApiError(422, 'validation_failed', 'Task metadata must be kept at least as long as inputs and outputs');
      }
      await tx.aiSettings.upsert({ where: { workspaceId }, create: { workspaceId, ...input }, update: input });
      await audit(tx, workspaceId, actor.id, 'ai_settings.changed', 'ai_settings', workspaceId);
      return next;
    });
  }

  usage(actor: Actor, id: string) {
    const workspaceId = uuid(id);
    return this.locked(actor, workspaceId, async (tx) => {
      const settings = await settingsOf(tx, workspaceId);
      const oldest = new Date(new Date().setUTCHours(0, 0, 0, 0) - settings.usageRetentionDays * 86_400_000);
      const rows = await tx.aiUsageDaily.findMany({
        where: { workspaceId, day: { gte: oldest } },
        orderBy: [{ day: 'desc' }, { providerKind: 'asc' }, { model: 'asc' }],
      });
      const { dailyRequests, dailyTokens, concurrency } = settings;
      return {
        limits: { dailyRequests, dailyTokens, concurrency },
        items: rows.map((row) => ({
          day: row.day.toISOString().slice(0, 10),
          providerKind: row.providerKind,
          model: row.model,
          tasks: row.tasks,
          inputTokens: Number(row.inputTokens),
          outputTokens: Number(row.outputTokens),
          estimatedTokens: Number(row.estimatedTokens),
          durationMs: Number(row.durationMs),
          cost: null,
        })),
      };
    });
  }

  create(actor: Actor, id: string, idempotencyKey: unknown, body: unknown) {
    const workspaceId = uuid(id);
    return withManager(this.db, actor, workspaceId, 'credentials.manage', async (tx) => {
      const input = parse(providerInput, body);
      const providerId = providerIdFor(workspaceId, parse(creationInput, { idempotencyKey }).idempotencyKey);
      if (input.endpointName !== undefined) this.checkEndpoint(input.kind, input.endpointName);
      const existing = await tx.aiProvider.findUnique({ where: { workspaceId_id: { workspaceId, id: providerId } } });
      if (existing) {
        if (existing.retiredAt) throw new ApiError(409, 'provider_retired', 'The provider created with this Idempotency-Key was retired');
        if (existing.kind !== input.kind || existing.displayName !== input.displayName || existing.endpointName !== (input.endpointName ?? null)) {
          throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was used for a different provider');
        }
        return { id: providerId, ...input, enabled: existing.enabled, version: existing.credentialVersion };
      }
      await tx.aiProvider.create({ data: { id: providerId, workspaceId, ...input }, select: { id: true } });
      await audit(tx, workspaceId, actor.id, 'ai_provider.created', 'ai_provider', providerId);
      return { id: providerId, ...input, enabled: false, version: 0 };
    });
  }

  setCredential(actor: Actor, id: string, rawProviderId: string, body: unknown) {
    const workspaceId = uuid(id);
    const providerId = uuid(rawProviderId);
    return withManager(this.db, actor, workspaceId, 'credentials.manage', async (tx) => {
      const input = parse(credentialInput, body);
      const provider = ownSettings(await findProvider(tx, workspaceId, providerId));
      if (HOST_AUTHENTICATED.has(provider.kind)) {
        throw new ApiError(409, 'host_authenticated', 'This provider signs in on its own host and stores no key');
      }
      if (!this.credentialKey) {
        throw new ApiError(503, 'credentials_unavailable', 'Credential encryption is not configured on this server');
      }
      requireVersion(provider.credentialVersion, input.version);
      const credentialId = randomUUID();
      const next = input.version + 1;
      const sealed = sealCredential(this.credentialKey, { workspaceId, providerId, credentialId, version: next }, input.apiKey);
      const lastFour = input.apiKey.length >= HINT_MINIMUM_LENGTH ? input.apiKey.slice(-4) : null;
      const replaced = await tx.aiCredential.deleteMany({ where: { workspaceId, providerId } });
      await tx.aiProvider.update({
        where: { workspaceId_id: { workspaceId, id: providerId } },
        data: { credentialVersion: next, validatedLiveAt: null },
        select: { id: true },
      });
      const { createdAt } = await tx.aiCredential.create({
        data: { id: credentialId, workspaceId, providerId, version: next, hint: lastFour, ...sealed },
        select: { createdAt: true },
      });
      await audit(tx, workspaceId, actor.id, replaced.count ? 'ai_credential.rotated' : 'ai_credential.set', 'ai_provider', providerId);
      return { providerId, version: next, lastFour, createdAt };
    });
  }

  async revokeCredential(actor: Actor, id: string, rawProviderId: string, query: unknown): Promise<void> {
    const workspaceId = uuid(id);
    const providerId = uuid(rawProviderId);
    await withManager(this.db, actor, workspaceId, 'credentials.manage', async (tx) => {
      const input = parse(revocationInput, query);
      const provider = ownSettings(await findProvider(tx, workspaceId, providerId));
      requireVersion(provider.credentialVersion, input.version);
      const removed = await tx.aiCredential.deleteMany({ where: { workspaceId, providerId } });
      if (!removed.count) throw notFound();
      await tx.aiProvider.update({
        where: { workspaceId_id: { workspaceId, id: providerId } },
        data: { enabled: false, validatedLiveAt: null, credentialVersion: input.version + 1 },
        select: { id: true },
      });
      await audit(tx, workspaceId, actor.id, 'ai_credential.revoked', 'ai_provider', providerId);
      if (provider.enabled) await audit(tx, workspaceId, actor.id, 'ai_provider.disabled', 'ai_provider', providerId);
    });
  }
}
