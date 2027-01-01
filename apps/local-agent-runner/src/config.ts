/**
 * The operator's configuration file on the runner host. It names which image runs and with what arguments, never how
 * the container is confined: mounts, user, capabilities and network are fixed in container.ts. Unknown keys refuse to
 * start.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { runnerCapabilities } from '@osp/shared';

const adapter = z.strictObject({
  /** An image id or digest, so what runs cannot change under the same name. */
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  args: z.array(z.string().max(1000)).max(50),
  /** Names only. Their values are taken from the runner's own environment. */
  env: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)).max(20),
  /** "name:port" the job may reach through its proxy. Empty: the job has no network. */
  allowedHosts: z.array(z.string().max(260).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}:[1-9]\d{0,4}$/, 'allowedHosts takes "name:port"')).max(10),
  cliVersion: z.string().min(1).max(100),
  capabilities: runnerCapabilities,
});

/** A session token of the vendor account. The runner does not carry one: a person signs in through the CLI itself. */
const SESSION_TOKENS = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CODEX_ACCESS_TOKEN']);

/** An image built from cli/. Its wrapper fixes the arguments, so configuration cannot add a flag that opens a tool. */
const vendor = adapter.extend({
  args: z.array(z.string()).max(0, 'A vendor adapter takes no args'),
  env: adapter.shape.env.refine((names) => names.every((name) => !SESSION_TOKENS.has(name)), 'env may not name a session token'),
});

const config = z.strictObject({
  apiUrl: z.url(),
  name: z.string().trim().min(1).max(100),
  tokenFile: z.string().min(1),
  caFile: z.string().min(1).optional(),
  /** A vendor adapter is listed when it pairs, and the server refuses to enable it (AI_PROVIDERS.md gates). */
  adapters: z
    .strictObject({ custom: adapter.optional(), claude_code: vendor.optional(), codex: vendor.optional() })
    .refine((all) => Object.keys(all).length > 0, 'At least one adapter'),
  /** The image built from proxy/Dockerfile, by id. Needed only with allowedHosts. */
  proxyImage: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
});

export type AdapterConfig = z.infer<typeof adapter>;
export type RunnerConfig = z.infer<typeof config>;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function parseConfig(value: unknown): RunnerConfig {
  const parsed = config.parse(value);
  const url = new URL(parsed.apiUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new Error('apiUrl must use https, except on the loopback address');
  }
  for (const { allowedHosts, capabilities } of Object.values(parsed.adapters)) {
    if (allowedHosts.length && !parsed.proxyImage) throw new Error('allowedHosts needs proxyImage');
    if (allowedHosts.length && capabilities.dataDestination !== 'remote') throw new Error('With allowedHosts, dataDestination must be "remote"');
  }
  return parsed;
}

export const loadConfig = (path: string): RunnerConfig => parseConfig(JSON.parse(readFileSync(path, 'utf8')));
