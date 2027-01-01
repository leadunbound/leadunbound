/** ADR-036: pair, ask for one job at a time, run it in its container, send the result, rotate the token. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { RUNNER_LIMITS, runnerJob, type RunnerError, type RunnerJob } from '@osp/shared';
import { createSend, type Send } from './client.js';
import type { AdapterConfig, RunnerConfig } from './config.js';
import { removeLeftovers, runContainer } from './container.js';

export { createSend } from './client.js';
export { loadConfig, parseConfig, type RunnerConfig } from './config.js';
export { createArgs, differences, networkDifferences, openEgress, reachesHost, removeLeftovers, runContainer, type Egress, type JobSpec } from './container.js';

const ROTATE_AFTER_MS = 24 * 3_600_000;
const credentials = z.strictObject({ runnerId: z.uuid(), token: z.string(), issuedAt: z.iso.datetime() });
type Credentials = z.infer<typeof credentials>;

/** Readable by the runner's own user only. Written whole or not at all. */
function save(path: string, value: Credentials): void {
  writeFileSync(`${path}.new`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

function load(path: string): Credentials | null {
  try {
    return credentials.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('The token file cannot be read', { cause: error });
  }
}

export class Unauthorized extends Error {}

/** What a CLI, or the wrapper around one, prints: its answer, or that its own sign-in has expired. */
const cliAnswer = z.union([
  z.strictObject({ output: z.unknown(), usage: z.strictObject({ inputTokens: z.int().min(0), outputTokens: z.int().min(0) }).optional() }),
  z.strictObject({ error: z.literal('auth_expired') }),
]);

export function createRunner(config: RunnerConfig, send: Send = createSend(config.apiUrl, config.caFile ? readFileSync(config.caFile, 'utf8') : undefined)) {
  let held = load(config.tokenFile);

  const authorized = async (path: string, body: unknown) => {
    const answer = await send(path, body, held!.token);
    if (answer.status === 401) throw new Unauthorized('The runner token is no longer accepted');
    return answer;
  };

  async function pair(code: string): Promise<void> {
    const answer = await send('pair', {
      code,
      name: config.name,
      adapters: Object.entries(config.adapters).map(([adapterId, { capabilities, cliVersion, image }]) => ({ adapterId, capabilities, cliVersion, imageDigest: image })),
    });
    if (answer.status !== 200) throw new Error(`Pairing was refused (${answer.status})`);
    const { runnerId, token } = z.object({ runnerId: z.uuid(), token: z.string() }).parse(answer.body);
    held = { runnerId, token, issuedAt: new Date().toISOString() };
    save(config.tokenFile, held);
  }

  async function rotate(): Promise<void> {
    if (Date.now() - Date.parse(held!.issuedAt) < ROTATE_AFTER_MS) return;
    const answer = await authorized('token', {});
    if (answer.status !== 200) return;
    held = { ...held!, token: z.object({ token: z.string() }).parse(answer.body).token, issuedAt: new Date().toISOString() };
    save(config.tokenFile, held);
  }

  /** The environment is built from nothing: only the listed names, from the operator's environment. */
  const environment = (adapter: AdapterConfig) => Object.fromEntries(adapter.env.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));

  async function execute(adapter: AdapterConfig | undefined, job: RunnerJob, signal: AbortSignal) {
    const failed = (error: RunnerError) => ({ status: 'failed' as const, error, usage: null });
    // The server names the adapter; one this runner does not have is not replaced by another.
    if (!adapter) return failed('cli_failed');
    const prompt = JSON.stringify({ model: job.model, instructions: job.instructions, evidence: job.evidence, outputSchema: job.outputSchema });
    const timeoutMs = Math.max(1000, Date.parse(job.deadline) - Date.now());
    const egress = adapter.allowedHosts.length ? { proxyImage: config.proxyImage!, allowedHosts: adapter.allowedHosts } : undefined;
    const end = await runContainer({ image: adapter.image, args: adapter.args, env: environment(adapter), ...(egress && { egress }) }, prompt, { timeoutMs, outputBytes: job.limits.outputBytes }, signal);
    if (!end.ok) return failed(end.error);
    let answer: z.infer<typeof cliAnswer>;
    try {
      answer = cliAnswer.parse(JSON.parse(end.stdout));
    } catch {
      return failed('invalid_response');
    }
    if ('error' in answer) return failed(answer.error);
    if (answer.output === undefined) return failed('invalid_response');
    return { status: 'succeeded' as const, output: answer.output, usage: answer.usage ?? null };
  }

  /** Takes at most one job. Returns whether there was one. */
  async function once(waitMs: number = RUNNER_LIMITS.waitMs): Promise<boolean> {
    if (!held) throw new Error('This runner is not paired');
    await rotate();
    const leased = await authorized('lease', { waitMs });
    if (leased.status === 204) return false;
    if (leased.status !== 200) throw new Error(`Asking for work failed (${leased.status})`);
    const job = runnerJob.parse(leased.body);
    const abort = new AbortController();
    const beat = async () => {
      try {
        const answer = await authorized(`jobs/${job.jobId}/heartbeat`, { leaseId: job.leaseId });
        if (answer.status === 404 || (answer.body as { cancel?: boolean } | null)?.cancel) abort.abort();
      } catch (error) {
        // Revocation stops the container at once; a passing network error does not.
        if (error instanceof Unauthorized) abort.abort();
      }
    };
    // The first heartbeat says the job has begun, so it is not queued again if this process then dies.
    await beat();
    const timer = setInterval(() => void beat(), job.heartbeatMs);
    const adapter = job.adapterId === 'grok' ? undefined : config.adapters[job.adapterId];
    let result: Awaited<ReturnType<typeof execute>>;
    try {
      result = await execute(adapter, job, abort.signal);
    } finally {
      clearInterval(timer);
    }
    const answer = await authorized(`jobs/${job.jobId}/result`, { leaseId: job.leaseId, ...result, cliVersion: adapter?.cliVersion ?? 'none', adapterVersion: '1' });
    console.log(`Job ${job.jobId}: ${result.status === 'succeeded' ? 'succeeded' : result.error}; the server answered ${answer.status}`);
    return true;
  }

  async function serve(signal: AbortSignal): Promise<void> {
    await removeLeftovers();
    while (!signal.aborted) {
      try {
        await once();
      } catch (error) {
        if (error instanceof Unauthorized) {
          await removeLeftovers();
          throw error;
        }
        console.error(error instanceof Error ? error.message : 'unknown error');
        await sleep(5000, undefined, { signal }).catch(() => {});
      }
    }
  }

  return { paired: () => held !== null, pair, once, serve };
}
