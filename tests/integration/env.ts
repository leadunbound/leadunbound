import { generateCredentialKeyPair } from '../../packages/shared/src/credential-envelope.js';

const pg = process.env.TEST_POSTGRES_HOST ?? '127.0.0.1:55432';
const url = (user: string, password: string, database = 'osp_test') =>
  `postgresql://${user}:${password}@${pg}/${database}`;

export const urls = {
  adminMaintenance: url('postgres', 'test-only-admin', 'postgres'),
  admin: url('postgres', 'test-only-admin'),
  migrator: url('osp_migrator', 'test-only-migrator'),
  app: url('osp_app', 'test-only-app'),
  worker: url('osp_worker', 'test-only-worker'),
};
export const valkeyUrl = process.env.TEST_VALKEY_URL ?? 'redis://127.0.0.1:56379';
export const APP_URL = 'http://app.test.invalid';
export const SECRET = 'test-only-secret-test-only-secret-000';
export const SUPPRESSION_KEY = 'test-only-suppression-key-000000000';
export const WEBHOOK_KEY = 'test-only-webhook-key-00000000000000';
export const CREDENTIAL_KEYS = generateCredentialKeyPair();
/** The test mail server of compose.test.yaml. */
export const mailPorts = {
  smtp: Number(process.env.TEST_SMTP_PORT ?? 53025),
  imap: Number(process.env.TEST_IMAP_PORT ?? 53143),
  web: Number(process.env.TEST_MAIL_WEB_PORT ?? 58080),
};
