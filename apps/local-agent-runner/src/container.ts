/**
 * ADR-036 section 3.1: one disposable container per job, built from this fixed specification and inspected before it
 * starts. The engine is reached only by this process; nothing of it, and nothing of the host, is given to the job.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const LABEL = 'osp.local-agent-runner';
const USER = '65534:65534';
const MEMORY = 512 * 1024 * 1024;
const PIDS = 128;
const TMPFS = { '/work': 'rw,noexec,nosuid,nodev,size=67108864,mode=1777', '/home/job': 'rw,noexec,nosuid,nodev,size=67108864,mode=1777' } as const;

export interface JobSpec {
  image: string;
  args: string[];
  /** Names and values. Nothing else is added to what the image itself declares. */
  env: Record<string, string>;
  /** Without it the job has no network. With it, its only way out is a proxy to the listed names. */
  egress?: Egress;
}

export interface Egress {
  proxyImage: string;
  /** "name:port" */
  allowedHosts: string[];
}

const PROXY = 'http://osp-proxy:3128';
const jobEnv = (spec: JobSpec, network: string): Record<string, string> => ({
  ...spec.env,
  ...(network === 'none' ? {} : { HTTP_PROXY: PROXY, HTTPS_PROXY: PROXY, http_proxy: PROXY, https_proxy: PROXY }),
  HOME: '/home/job',
});

export function createArgs(spec: JobSpec, network = 'none'): string[] {
  return [
    'create', '--interactive', '--pull', 'never', '--label', LABEL,
    '--network', network, '--read-only', '--user', USER, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--ipc', 'private', '--memory', String(MEMORY), '--memory-swap', String(MEMORY), '--cpus', '1', '--pids-limit', String(PIDS),
    '--log-driver', 'none', '--workdir', '/work',
    ...Object.entries(TMPFS).flatMap(([path, options]) => ['--tmpfs', `${path}:${options}`]),
    ...Object.entries(jobEnv(spec, network)).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
    spec.image,
    ...spec.args,
  ];
}

type Inspected = {
  Config: { User: string; Image: string; Env: string[] | null };
  HostConfig: Record<string, unknown>;
  Mounts: unknown[] | null;
};

const empty = (value: unknown) => value === null || value === undefined || value === '' || (typeof value === 'object' && Object.keys(value as object).length === 0);

/** Every way the created container differs from the specification. Anything listed means it is not started. */
export function differences(spec: JobSpec, container: Inspected, imageEnv: string[], network = 'none'): string[] {
  const host = container.HostConfig;
  const found: string[] = [];
  const must = (name: string, ok: boolean) => {
    if (!ok) found.push(name);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  must('NetworkMode', host.NetworkMode === network);
  must('ReadonlyRootfs', host.ReadonlyRootfs === true);
  must('Privileged', host.Privileged === false);
  must('CapDrop', same(host.CapDrop, ['ALL']));
  must('SecurityOpt', same(host.SecurityOpt, ['no-new-privileges']));
  must('IpcMode', host.IpcMode === 'private');
  must('Memory', host.Memory === MEMORY);
  must('PidsLimit', host.PidsLimit === PIDS);
  must('NanoCpus', host.NanoCpus === 1_000_000_000);
  must('Tmpfs', same(Object.entries((host.Tmpfs ?? {}) as Record<string, string>).sort(), Object.entries(TMPFS).sort()));
  for (const name of ['Binds', 'CapAdd', 'Devices', 'DeviceRequests', 'DeviceCgroupRules', 'VolumesFrom', 'PidMode', 'UTSMode', 'UsernsMode', 'GroupAdd', 'PortBindings', 'ExtraHosts', 'Links', 'Mounts']) {
    must(name, empty(host[name]));
  }
  // An image that declares a volume would get a writable one here.
  must('container mounts', empty(container.Mounts));
  must('User', container.Config.User === USER);
  must('Image', container.Config.Image === spec.image);
  const allowed = new Set([...imageEnv, ...Object.entries(jobEnv(spec, network)).map(([name, value]) => `${name}=${value}`)]);
  must('Env', (container.Config.Env ?? []).every((entry) => allowed.has(entry) || (entry.startsWith('HOME=') && imageEnv.includes(entry))));
  return found;
}

const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 4 * 1024 * 1024 })).stdout.trim();

export type JobEnd = { ok: true; stdout: string } | { ok: false; error: 'cancelled' | 'timeout' | 'output_too_large' | 'cli_failed' | 'isolation_refused' };

type Network = { Internal: boolean; Driver: string; EnableIPv6: boolean; Options: Record<string, string> | null };

/** A job network must have no route out and no address of the host on it. */
export function networkDifferences(network: Network): string[] {
  return [
    ...(network.Internal === true ? [] : ['Internal']),
    ...(network.Driver === 'bridge' ? [] : ['Driver']),
    ...(network.EnableIPv6 === false ? [] : ['EnableIPv6']),
    ...(network.Options?.['com.docker.network.bridge.inhibit_ipv4'] === 'true' ? [] : ['inhibit_ipv4']),
  ];
}

const hostAddresses = () => Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((one) => one.address.split('%')[0]!));

/** ADR-036: a canary on the host must be unreachable from the job's network, whatever the engine says it did. */
export async function reachesHost(network: string, proxyImage: string): Promise<boolean> {
  const canary = createServer((socket) => socket.end());
  await new Promise<void>((done) => canary.listen(0, '0.0.0.0', done));
  try {
    const port = String((canary.address() as { port: number }).port);
    const gateways = (await docker('network', 'inspect', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}', network)).split(' ').filter(Boolean);
    const targets = [...gateways, ...hostAddresses().filter((address) => /^\d/.test(address) && !address.startsWith('127.'))];
    const answers = await Promise.all(
      targets.map((target) =>
        docker('run', '--rm', '--pull', 'never', '--label', LABEL, '--network', network, ...confined(64), proxyImage, 'probe', target, port).then(
          () => true,
          // Only the probe's own "not reached" counts. A probe that could not run proves nothing.
          (error: { code?: number }) => {
            if (error.code !== 1) throw error;
            return false;
          },
        ),
      ),
    );
    return answers.includes(true);
  } finally {
    canary.close();
  }
}

const confined = (memoryMb: number) => [
  '--read-only', '--user', USER, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', `${memoryMb}m`, '--pids-limit', '64', '--log-driver', 'none',
];

/** One job's network and proxy. Throws, leaving nothing behind, if either differs from what it must be. */
export async function openEgress(egress: Egress): Promise<{ network: string; close: () => Promise<void> }> {
  const network = `osp-job-${randomUUID()}`;
  let proxy: string | undefined;
  let attached: ReturnType<typeof spawn> | undefined;
  const close = async () => {
    attached?.kill('SIGKILL');
    if (proxy) await docker('rm', '--force', '--volumes', proxy).catch(() => console.error('A job proxy could not be removed'));
    await docker('network', 'rm', network).catch(() => console.error('A job network could not be removed'));
  };
  await docker('network', 'create', '--internal', '--label', LABEL, '--opt', 'com.docker.network.bridge.inhibit_ipv4=true', network);
  try {
    const [inspected] = JSON.parse(await docker('network', 'inspect', network)) as [Network];
    const wrong = networkDifferences(inspected);
    if (wrong.length) throw new Error(`The job network differs from the specification (${wrong.join(', ')})`);
    if (await reachesHost(network, egress.proxyImage)) throw new Error('The job network reaches this host');
    const settings = JSON.stringify({ allow: egress.allowedHosts, deny: hostAddresses() });
    proxy = await docker('create', '--pull', 'never', '--label', LABEL, '--network', 'bridge', ...confined(128), egress.proxyImage, settings);
    await docker('network', 'connect', '--alias', 'osp-proxy', network, proxy);
    const child = spawn('docker', ['start', '--attach', proxy], { stdio: ['ignore', 'pipe', 'ignore'] });
    attached = child;
    await new Promise<void>((ready, fail) => {
      const timer = setTimeout(() => fail(new Error('The job proxy did not start')), 15_000);
      child.stdout.on('data', (part: Buffer) => {
        if (part.includes('ready')) ready(void clearTimeout(timer));
      });
      child.on('close', () => fail(new Error('The job proxy stopped')));
      child.on('error', fail);
    });
    return { network, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Creates, checks, runs and removes one container. The prompt goes in on standard input. */
export async function runContainer(spec: JobSpec, input: string, limits: { timeoutMs: number; outputBytes: number }, signal: AbortSignal): Promise<JobEnd> {
  let egress: Awaited<ReturnType<typeof openEgress>> | undefined;
  let id: string | undefined;
  try {
    let network = 'none';
    try {
      if (spec.egress) {
        egress = await openEgress(spec.egress);
        network = egress.network;
      }
      id = await docker(...createArgs(spec, network));
    } catch (error) {
      console.error(`The job could not be set up: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}`);
      return { ok: false, error: 'isolation_refused' };
    }
    const [container] = JSON.parse(await docker('container', 'inspect', id)) as [Inspected];
    const imageEnv = JSON.parse(await docker('image', 'inspect', '--format', '{{json .Config.Env}}', spec.image)) as string[] | null;
    const wrong = differences(spec, container, imageEnv ?? [], network);
    if (wrong.length) {
      console.error(`The container differs from the specification (${wrong.join(', ')}); it is not started`);
      return { ok: false, error: 'isolation_refused' };
    }
    if (signal.aborted) return { ok: false, error: 'cancelled' };
    return await start(id, input, limits, signal);
  } finally {
    if (id) await docker('rm', '--force', '--volumes', id).catch(() => console.error('A job container could not be removed'));
    await egress?.close();
  }
}

function start(id: string, input: string, limits: { timeoutMs: number; outputBytes: number }, signal: AbortSignal): Promise<JobEnd> {
  return new Promise((resolve) => {
    // Standard error is discarded: it is never stored or sent.
    const child = spawn('docker', ['start', '--attach', '--interactive', id], { stdio: ['pipe', 'pipe', 'ignore'] });
    const parts: Buffer[] = [];
    let size = 0;
    let stopped: 'cancelled' | 'timeout' | 'output_too_large' | undefined;
    const stop = (why: NonNullable<typeof stopped>) => {
      stopped ??= why;
      docker('kill', id).catch(() => {}).finally(() => child.kill('SIGKILL'));
    };
    const timer = setTimeout(() => stop('timeout'), limits.timeoutMs);
    const cancel = () => stop('cancelled');
    signal.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > limits.outputBytes) stop('output_too_large');
      else parts.push(part);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const done = (end: JobEnd) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      resolve(end);
    };
    child.on('error', () => done({ ok: false, error: 'cli_failed' }));
    child.on('close', (code) => {
      if (stopped) return done({ ok: false, error: stopped });
      done(code === 0 ? { ok: true, stdout: Buffer.concat(parts).toString('utf8') } : { ok: false, error: 'cli_failed' });
    });
  });
}

/** Containers left by a run that was stopped. */
export async function removeLeftovers(): Promise<void> {
  const ids = (await docker('ps', '--all', '--quiet', '--filter', `label=${LABEL}`)).split('\n').filter(Boolean);
  if (ids.length) await docker('rm', '--force', '--volumes', ...ids);
  const networks = (await docker('network', 'ls', '--quiet', '--filter', `label=${LABEL}`)).split('\n').filter(Boolean);
  if (networks.length) await docker('network', 'rm', ...networks);
}
