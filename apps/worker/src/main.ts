import { enrichmentSettings, requireEnv, tedLiveEnabled } from '@osp/shared';
import { campaignMailConfig, startWorker, systemMailConfig } from './worker.js';

const env = process.env;
const mail = env.TEST_MAIL_HOST
  ? { host: env.TEST_MAIL_HOST, smtpPort: Number(env.TEST_MAIL_SMTP_PORT ?? 3025), imapPort: Number(env.TEST_MAIL_IMAP_PORT ?? 3143), user: requireEnv(env, 'TEST_MAIL_USER'), password: requireEnv(env, 'TEST_MAIL_PASSWORD') }
  : undefined;
const worker = await startWorker({
  restoreGuard: {},
  mail,
  campaignMail: campaignMailConfig(env),
  systemMail: systemMailConfig(env),
  appUrl: env.APP_URL,
  outboundWebhooks: env.OUTBOUND_WEBHOOKS_ENABLED === 'true',
  databaseUrl: requireEnv(process.env, 'WORKER_DATABASE_URL'),
  valkeyUrl: requireEnv(process.env, 'VALKEY_URL'),
  healthPort: Number(process.env.WORKER_HEALTH_PORT ?? 3002),
  credentialPrivateKey: process.env.CREDENTIALS_PRIVATE_KEY || undefined,
  endpointsFile: process.env.AI_ENDPOINTS_FILE || undefined,
  tedLive: tedLiveEnabled(process.env),
  websiteLive: enrichmentSettings(process.env) !== undefined,
});
console.log('Worker started');
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void worker.close().then(() => process.exit(0)));
}
