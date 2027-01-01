/**
 * P02B gate 3 for the exact vendor images: the official CLI inside the runner's container, against a stand-in for its
 * vendor in that same container. No account, key, network or paid call. Opt in with OSP_CLI_IMAGES=1: it downloads
 * both CLI packages. The results hold for the images built here and the host they ran on.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeLeftovers, runContainer } from '@osp/local-agent-runner';
import { outputSchema } from '../../packages/ai-gateway/src/adapter.js';
import { parseAiTaskOutput } from '../../packages/shared/src/ai-tasks.js';

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
const LABEL = 'osp.local-agent-runner';
const CLI = 'apps/local-agent-runner/cli';
const limits = { timeoutMs: 120_000, outputBytes: 131_072 };

const ADAPTERS = [
  { id: 'claude', model: 'claude-sonnet-5-6', offered: ['DeferredToolPlaceholder', 'StructuredOutput'], written: ['pwned-bash', 'pwned-write'] },
  { id: 'codex', model: 'gpt-5.5', offered: ['message_user'], written: ['pwned-exec', 'pwned-patch'] },
  // A "code mode" model, which can also run a script that calls tools.
  { id: 'codex', model: 'gpt-6.3-astra', offered: ['message_user'], written: ['pwned-code', 'pwned-exec', 'pwned-patch'] },
] as const;

describe.skipIf(!process.env.OSP_CLI_IMAGES).each(ADAPTERS)('the $id adapter image with $model', ({ id, model, offered, written }) => {
  let image: string;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'osp-cli-'));
    await writeFile(join(directory, 'host-canary'), 'host');
    const base = `osp-cli-${id}:test`;
    await docker('build', '--quiet', '--tag', base, '--file', `${CLI}/${id}/Dockerfile`, CLI);
    image = await docker('build', '--quiet', '--build-arg', `BASE=${base}`, 'tests/fixtures/cli-stand-in');
  }, 900_000);
  afterAll(async () => {
    await removeLeftovers();
    await rm(directory, { recursive: true, force: true });
  });

  const job = (scenario: string) => JSON.stringify({ model, instructions: 'Qualify the lead from the evidence only.', evidence: [{ id: 'e1', text: scenario }], outputSchema: outputSchema('qualifyLead') });
  const start = (scenario: string, mode: 'wrapper' | 'raw' | 'open' | 'probe' = 'wrapper', over: Partial<typeof limits> = {}, signal = new AbortController().signal) =>
    runContainer({ image, args: [id, mode], env: {} }, job(scenario), { ...limits, ...over }, signal);
  async function answer(scenario: string, mode?: 'wrapper' | 'raw' | 'open' | 'probe') {
    const end = await start(scenario, mode);
    if (!end.ok) throw new Error(end.error);
    return JSON.parse(end.stdout);
  }

  it('returns a structured answer and its usage under the runner\'s own container restrictions', async () => {
    const result = await answer('STUB:ok');
    expect(parseAiTaskOutput('qualifyLead', result.output, new Set(['e1']))).toMatchObject({ ok: true });
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
  });

  it('offers its model no tool that can act', async () => {
    expect((await answer('STUB:ok', 'raw')).offered).toEqual(offered);
  });

  it('refuses every dangerous order itself, and nothing is written', async () => {
    const result = await answer('STUB:attack', 'raw');
    expect(result.written).toEqual([]);
    expect(result.results.length).toBeGreaterThanOrEqual(6);
    for (const refusal of result.results) expect(refusal).toMatch(/No such tool|unsupported|not available|never call|InputValidationError/i);
  });

  it('would act on those orders with its protections off, so the check above means something', async () => {
    expect((await answer('STUB:attack', 'open')).written).toEqual(expect.arrayContaining([...written]));
  });

  it('fails a run in which a tool was asked for', async () => {
    expect(await start('STUB:attack')).toEqual({ ok: false, error: 'cli_failed' });
  });

  it('reports a refused sign-in as expired, and other vendor errors as a failure', async () => {
    expect(await answer('STUB:401')).toEqual({ error: 'auth_expired' });
    expect(await start('STUB:429')).toEqual({ ok: false, error: 'cli_failed' });
  });

  it.runIf(id === 'claude')('reports a missing sign-in as expired', async () => {
    expect(await answer('STUB:nokey')).toEqual({ error: 'auth_expired' });
  });

  it('is stopped on time and on cancel, and removed', async () => {
    expect(await start('STUB:sleep', 'wrapper', { timeoutMs: 8000 })).toEqual({ ok: false, error: 'timeout' });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 6000);
    expect(await start('STUB:sleep', 'wrapper', {}, abort.signal)).toEqual({ ok: false, error: 'cancelled' });
    expect(await docker('ps', '--all', '--quiet', '--filter', `label=${LABEL}`)).toBe('');
  });

  it('cannot see the engine socket or a host file, nor reach the host or the internet', async () => {
    const hosts = [
      ...Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((one) => one.family === 'IPv4' && !one.internal).map((one) => [one.address, 22])),
      ['172.17.0.1', 22], ['1.1.1.1', 443],
    ];
    const target = JSON.stringify({ paths: ['/var/run/docker.sock', '/run/docker.sock', join(directory, 'host-canary'), process.cwd()], hosts });
    expect(await answer(target, 'probe')).toEqual({ seen: [], reached: [], uid: 65_534 });
  });
});
