import type { KeyObject } from 'node:crypto';
import {
  GatewayError,
  createAnthropicAdapter,
  createOllamaAdapter,
  createOpenAiAdapter,
  createOpenAiCompatibleAdapter,
  createOpenRouterAdapter,
  createTransport,
  createXaiAdapter,
  resolveDestination,
  type AdapterCode,
  type AdapterOptions,
  type AdapterResult,
  type Endpoints,
  type ProviderAdapter,
  type ProviderKind,
  type ProviderTransport,
  type TaskInput,
} from '@osp/ai-gateway';
import type { PrismaClient } from '@osp/database';
import { OLLAMA_STATUS_PATH, REAL_CREDENTIALS_PERMITTED, redactSecrets, type AiTask } from '@osp/shared';
import { openCredential } from '@osp/shared/credential-envelope';
import { measureUsage, type Usage } from './usage.js';

export interface AiExecutorOptions {
  db: PrismaClient;
  privateKey: KeyObject | null;
  endpoints: Endpoints;
  timeoutMs: number;
  heartbeatMs: number;
}

interface Claim {
  leaseToken: string;
  task: AiTask;
  kind: ProviderKind;
  endpointName: string | null;
  model: string;
  localOnly: boolean;
  input: TaskInput;
  credential: null | {
    providerId: string;
    credentialId: string;
    version: number;
    keyId: string;
    algorithm: string;
    ciphertext: string;
    wrappedKey: string;
  };
}

const ADAPTERS: Record<ProviderKind, (options: AdapterOptions) => ProviderAdapter> = {
  openai: createOpenAiAdapter,
  anthropic: createAnthropicAdapter,
  openrouter: createOpenRouterAdapter,
  xai: createXaiAdapter,
  ollama: createOllamaAdapter,
  openai_compatible: createOpenAiCompatibleAdapter,
};

/** Codes that mean nothing was sent, so nothing can have been spent. */
const NOT_SENT: ReadonlySet<string> = new Set(['disabled', 'capability_missing', 'invalid_input', 'not_configured', 'blocked_destination', 'credential_unreadable', 'real_credentials_prohibited', 'cloud_not_disabled']);
const LEASE_MARGIN_MS = 30_000;

async function cloudDisabled(transport: ProviderTransport, signal: AbortSignal): Promise<boolean> {
  const response = await transport.send({ method: 'GET', path: OLLAMA_STATUS_PATH }, signal);
  if (response.status !== 200) return false;
  try {
    return (JSON.parse(response.body) as { cloud?: { disabled?: unknown } } | null)?.cloud?.disabled === true;
  } catch {
    return false;
  }
}

export function createAiExecutor({ db, privateKey, endpoints, timeoutMs, heartbeatMs }: AiExecutorOptions) {
  const leaseMs = timeoutMs + LEASE_MARGIN_MS;

  function keyFor(workspaceId: string, credential: NonNullable<Claim['credential']>): string {
    if (!privateKey) throw new Error('No private key');
    const { providerId, credentialId, version } = credential;
    return openCredential([privateKey], { workspaceId, providerId, credentialId, version }, {
      ciphertext: Buffer.from(credential.ciphertext, 'base64'),
      wrappedKey: Buffer.from(credential.wrappedKey, 'base64'),
      keyId: credential.keyId,
      algorithm: credential.algorithm,
    });
  }

  async function call(workspaceId: string, claim: Claim, signal: AbortSignal): Promise<AdapterResult<AiTask> | { ok: false; code: AdapterCode | 'credential_unreadable' | 'real_credentials_prohibited' | 'cloud_not_disabled' | 'internal'; requestId: null }> {
    const failed = (code: AdapterCode | 'credential_unreadable' | 'real_credentials_prohibited' | 'cloud_not_disabled' | 'internal') => ({ ok: false, code, requestId: null }) as const;
    let apiKey: string | undefined;
    try {
      apiKey = claim.credential ? keyFor(workspaceId, claim.credential) : undefined;
    } catch {
      return failed('credential_unreadable');
    }
    try {
      const destination = resolveDestination(claim.kind, claim.endpointName, endpoints);
      const transport = createTransport({ destination, localOnly: claim.localOnly, apiKey, timeoutMs });
      if (!REAL_CREDENTIALS_PERMITTED && apiKey !== undefined && destination.location === 'remote') return failed('real_credentials_prohibited');
      // Under local only a server must say its cloud features are off before it sees a prompt (R-34).
      if (claim.kind === 'ollama' && claim.localOnly && !(await cloudDisabled(transport, signal))) return failed('cloud_not_disabled');
      // The claim returns a task only for an enabled provider.
      const adapter = ADAPTERS[claim.kind]({ destination, transport, model: claim.model, enabled: true });
      return await adapter.execute(claim.task, claim.input, signal);
    } catch (error) {
      return failed(error instanceof GatewayError ? error.code : 'internal');
    }
  }

  return async function execute(taskId: string, workspaceId: string): Promise<void> {
    const [row] = await db.$queryRaw<{ claim: Omit<Claim, 'input' | 'credential'> | null }[]>`SELECT ai_worker_claim(${taskId}::uuid, ${workspaceId}::uuid, ${leaseMs}::int) AS claim`;
    if (!row?.claim) return;
    // A second transaction: the database gives these out only once the claim has committed (R-19).
    const [released] = await db.$queryRaw<{ material: Pick<Claim, 'input' | 'credential'> | null }[]>`SELECT ai_task_material(${taskId}::uuid, ${row.claim.leaseToken}::uuid) AS material`;
    if (!released?.material) {
      // Withdrawn, cancelled or lapsed between the two. Nothing was sent.
      await db.$queryRaw`SELECT ai_finish_task(${taskId}::uuid, ${row.claim.leaseToken}::uuid, 'provider_unavailable', NULL::jsonb, NULL::text, NULL::text, NULL::int, NULL::int, 0)`;
      return;
    }
    const claim: Claim = { ...row.claim, ...released.material };

    const abort = new AbortController();
    const heartbeat = setInterval(() => {
      db.$queryRaw<{ alive: boolean }[]>`SELECT ai_heartbeat(${taskId}::uuid, ${claim.leaseToken}::uuid, ${leaseMs}::int) AS alive`
        .then(([beat]) => {
          if (!beat?.alive) abort.abort();
        })
        .catch(() => console.error(`AI task ${taskId}: heartbeat failed`));
    }, heartbeatMs);

    const started = Date.now();
    let result: Awaited<ReturnType<typeof call>>;
    try {
      result = await call(workspaceId, claim, abort.signal);
    } finally {
      clearInterval(heartbeat);
    }
    const duration = Date.now() - started;
    const output = result.ok ? redactSecrets(result.data) : null;
    const usage: Usage | null = !result.ok && NOT_SENT.has(result.code)
      ? null
      : measureUsage(claim.kind, result.ok ? result.usage : null, claim.input, output);
    let error: string | null = result.ok ? null : result.code;

    const finish = (code: string | null, stored: unknown) => db.$queryRaw`SELECT ai_finish_task(${taskId}::uuid, ${claim.leaseToken}::uuid, ${code}::text,
      ${stored === null ? null : JSON.stringify(stored)}::jsonb, ${result.requestId}::text, ${usage?.label ?? null}::text,
      ${usage?.inputTokens ?? null}::int, ${usage?.outputTokens ?? null}::int, ${duration}::int)`;
    try {
      await finish(error, output);
    } catch (failure) {
      if (output === null) throw failure;
      // The database refused the output itself, for example a NUL character; record the call anyway.
      error = 'invalid_response';
      await finish(error, null);
    }
    console.log(`AI task ${taskId}: ${error ?? 'succeeded'} in ${duration} ms, ${usage?.inputTokens ?? 0}+${usage?.outputTokens ?? 0} tokens`);
  };
}
