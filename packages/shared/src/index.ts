import { z } from 'zod';

export const ROLES = ['owner', 'admin', 'member'] as const;
export type Role = (typeof ROLES)[number];

const all: readonly Role[] = ['owner', 'admin', 'member'];
const managers: readonly Role[] = ['owner', 'admin'];
const ownerOnly: readonly Role[] = ['owner'];

/** ADR-020. Actions for later phases are declared now so the matrix is reviewable. */
export const PERMISSIONS = {
  'workspace.read': all,
  'jobs.demo': all,
  'leads.manage': all,
  'agents.configure': all,
  'drafts.prepare': all,
  'workspace.update': managers,
  'members.manage': managers,
  'members.emails.read': managers,
  'admins.manage': ownerOnly,
  'credentials.manage': managers,
  'outreach.approve': managers,
  'campaign.activate': managers,
  'ownership.manage': ownerOnly,
  'billing.manage': ownerOnly,
  'workspace.delete': ownerOnly,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export const ROLE_PERMISSION = {
  member: 'members.manage',
  admin: 'admins.manage',
  owner: 'ownership.manage',
} as const satisfies Record<Role, Permission>;

/**
 * No stored key may be sent to a provider outside the operator's own network while the security
 * prerequisites for real credentials are open (see docs/KNOWN-LIMITATIONS.md). Changing this is an
 * owner decision.
 */
export const REAL_CREDENTIALS_PERMITTED: boolean = false;

export const AI_QUEUE = 'osp-ai';
/** Ollama's native API and a local server's own report of whether its cloud features are off. */
export const OLLAMA_STATUS_PATH = '/api/status';
export const aiQueueMessageSchema = z.strictObject({
  taskId: z.uuid(),
  workspaceId: z.uuid(),
});
export type AiQueueMessage = z.infer<typeof aiQueueMessageSchema>;

export const WEBSITE_FETCH_JOB = 'knowledge.fetch';
export const COMPANY_FETCH_JOB = 'company.fetch';

/**
 * P04: whether a prospective company's website may be requested, and how often a day in one workspace. Set by
 * whoever runs the server; off unless `ENRICHMENT_LIVE_ENABLED` is exactly `true`.
 */
export function enrichmentSettings(env: Record<string, string | undefined>): { dailyLimit: number } | undefined {
  if (env.ENRICHMENT_LIVE_ENABLED !== 'true') return undefined;
  const limit = Number(env.ENRICHMENT_DAILY_LIMIT || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('ENRICHMENT_DAILY_LIMIT must be a whole number from 1 to 1000');
  return { dailyLimit: limit };
}
export const DEMO_QUEUE = 'osp-jobs';
export const DEMO_JOB_TYPE = 'demo.count-members';

export const queueMessageSchema = z.strictObject({
  jobId: z.uuid(),
  workspaceId: z.uuid(),
});
export type QueueMessage = z.infer<typeof queueMessageSchema>;

export function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}
export * from './ai-tasks.js';
export * from './redaction.js';
export * from './signals.js';
export * from './exclusions.js';
export * from './classify.js';
export * from './priority.js';
export * from './page-text.js';
export * from './icp.js';
export * from './icp-match.js';
export * from './eligibility.js';
export * from './score.js';
export * from './runner.js';

/**
 * PG-08: whether TED may be requested for real on this installation. Set by whoever runs the server, read at start
 * by the API and the worker; off unless exactly `true`. It stays off until a person has read and dated the source's
 * terms (CR-004) and the privacy prerequisites are met. A workspace's source still needs its own review and enablement.
 */
export const tedLiveEnabled = (env: Record<string, string | undefined>): boolean => env.TED_LIVE_ENABLED === 'true';
export const TED_FETCH_JOB = 'ted.fetch';

/**
 * PG-16: whether any RSS or Atom feed may be requested for real. It stays `false` until a person has read and dated
 * the terms of the feeds to be read (CR-004) and live use is approved. A reviewed code change, not a setting.
 * Before it changes, redirects must be dealt with: a source's authorization does not cover another publisher.
 */
export const RSS_LIVE_ENABLED: boolean = false;
export const RSS_FETCH_JOB = 'rss.fetch';
/** Every job that reads a source. They share the workspace's daily limit. */
export const SOURCE_FETCH_JOBS: string[] = [TED_FETCH_JOB, RSS_FETCH_JOB];
export * from './outreach.js';
export * from './inbox.js';
