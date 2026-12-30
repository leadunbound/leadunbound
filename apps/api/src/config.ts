import { requireEnv, tedLiveEnabled, enrichmentSettings } from '@osp/shared';

export interface ApiConfig {
  databaseUrl: string;
  secret: string;
  appUrl: string;
  port: number;
  host: string;
  /** Addresses or CIDR ranges of reverse proxies whose X-Forwarded-For is believed. */
  trustedProxies?: string[];
  credentialPublicKey?: string;
  /** Keys the blocklist's hashes. Held by the API, never stored in the database. */
  suppressionKey?: string;
  /** Derives webhook secrets (SF-16). Held by the API, never stored in the database. */
  webhookKey?: string;
  /** The operator's approved endpoints (AI_PROVIDERS.md). */
  aiEndpointsFile?: string;
  /** Server setting `TED_LIVE_ENABLED`: live TED requests. Off when absent. */
  tedLive?: boolean;
  /** Server setting `OUTBOUND_WEBHOOKS_ENABLED`: the worker posts events. Shown to managers; the worker decides. */
  outboundWebhooks?: boolean;
  /** R-39: where the restore marker is kept. The server's entry point always sets it; tests that leave it out have no hold. */
  restoreGuard?: { valkeyUrl: string; everyMs?: number };
  /** Not settable from the environment. */
  authRateLimit?: boolean;
  /** Lets a TED fetch be queued for a test worker's fake server. Not settable from the environment. */
  tedTestOnly?: boolean;
  /** The same for an RSS fetch. Not settable from the environment. */
  rssTestOnly?: boolean;
  /** P04: company website fetching, with its daily budget. Absent while off. */
  enrichment?: { dailyLimit: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    databaseUrl: requireEnv(env, 'DATABASE_URL'),
    secret: requireEnv(env, 'BETTER_AUTH_SECRET'),
    appUrl: new URL(requireEnv(env, 'APP_URL')).origin,
    port: Number(env.API_PORT ?? 3001),
    host: env.API_HOST ?? '127.0.0.1',
    trustedProxies: (env.TRUSTED_PROXIES ?? '').split(',').map((v) => v.trim()).filter(Boolean),
    credentialPublicKey: env.CREDENTIALS_PUBLIC_KEY || undefined,
    suppressionKey: env.SUPPRESSION_HASH_KEY || undefined,
    webhookKey: env.WEBHOOK_SIGNING_KEY || undefined,
    aiEndpointsFile: env.AI_ENDPOINTS_FILE || undefined,
    tedLive: tedLiveEnabled(env),
    outboundWebhooks: env.OUTBOUND_WEBHOOKS_ENABLED === 'true',
    enrichment: enrichmentSettings(env),
    restoreGuard: { valkeyUrl: requireEnv(env, 'VALKEY_URL') },
  };
}
