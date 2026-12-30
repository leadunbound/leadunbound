/** ADR-036: the runner protocol, version 1, as both ends check it. */
import { z } from 'zod';

export const RUNNER_PROTOCOL = 1;
export const RUNNER_PROTOCOL_HEADER = 'osp-runner-protocol';
export const RUNNER_ADAPTERS = ['claude_code', 'codex', 'grok', 'custom'] as const;
export const RUNNER_LIMITS = Object.freeze({ pairBytes: 4096, heartbeatBytes: 4096, leaseBytes: 16_384, jobBytes: 262_144, outputBytes: 131_072, waitMs: 25_000, heartbeatMs: 15_000 });
/** Stable codes a runner may report. Nothing the CLI printed is ever sent. */
export const RUNNER_ERRORS = ['cancelled', 'timeout', 'auth_expired', 'invalid_response', 'output_too_large', 'cli_failed', 'isolation_refused'] as const;
export type RunnerError = (typeof RUNNER_ERRORS)[number];

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const version = z.string().min(1).max(100);

export const runnerCapabilities = z.strictObject({
  structuredOutput: z.boolean(),
  toolFree: z.boolean(),
  reportsUsage: z.boolean(),
  cancellation: z.boolean(),
  dataDestination: z.enum(['local', 'remote']),
  authentication: z.enum(['none', 'api_key', 'subscription']),
});

export const runnerPairRequest = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  name: z.string().trim().min(1).max(100),
  adapters: z
    .array(z.strictObject({ adapterId: z.enum(RUNNER_ADAPTERS), capabilities: runnerCapabilities, cliVersion: version, imageDigest: digest }))
    .min(1)
    .max(RUNNER_ADAPTERS.length)
    .refine((items) => new Set(items.map((item) => item.adapterId)).size === items.length),
});

export const runnerLeaseRequest = z.strictObject({ waitMs: z.int().min(0).max(RUNNER_LIMITS.waitMs).optional() });
export const runnerHeartbeatRequest = z.strictObject({ leaseId: z.uuid() });

const count = z.int().min(0).max(100_000_000);
export const runnerResultRequest = z
  .strictObject({
    leaseId: z.uuid(),
    status: z.enum(['succeeded', 'failed']),
    output: z.unknown().optional(),
    error: z.enum(RUNNER_ERRORS).optional(),
    usage: z.strictObject({ inputTokens: count, outputTokens: count }).nullable(),
    cliVersion: version,
    adapterVersion: version,
  })
  .refine((body) => (body.status === 'succeeded' ? body.output !== undefined && body.error === undefined : body.output === undefined && body.error !== undefined));

/** What a runner is given. It carries no executable, argument, path, variable or address. */
export const runnerJob = z.strictObject({
  jobId: z.uuid(),
  leaseId: z.uuid(),
  task: z.string().max(64),
  adapterId: z.enum(RUNNER_ADAPTERS),
  model: z.string().max(200),
  instructions: z.string().max(16_000),
  evidence: z.array(z.strictObject({ id: z.string().max(64), text: z.string().max(4000) })).max(50),
  outputSchema: z.unknown(),
  deadline: z.iso.datetime(),
  heartbeatMs: z.int().min(1000).max(60_000),
  limits: z.strictObject({ outputBytes: z.int().min(1).max(RUNNER_LIMITS.outputBytes) }),
});
export type RunnerJob = z.infer<typeof runnerJob>;
