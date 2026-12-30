import pg from 'pg';
import { createApp } from '@osp/api';
import { issueBootstrapToken } from '@osp/auth';
import { APP_URL, CREDENTIAL_KEYS, SECRET, SUPPRESSION_KEY, WEBHOOK_KEY, urls } from './env.js';

export type App = Awaited<ReturnType<typeof createApp>>;
export const PASSWORD = 'correct-horse-battery-staple';

export const startApp = (authRateLimit = false, trustedProxies: string[] = [], credentialPublicKey: string | undefined = CREDENTIAL_KEYS.publicKey, aiEndpointsFile?: string, tedTestOnly = false, suppressionKey: string | null = SUPPRESSION_KEY, rssTestOnly = false, webhookKey: string | null = WEBHOOK_KEY, tedLive = false, enrichment?: { dailyLimit: number }) =>
  createApp({ databaseUrl: urls.app, secret: SECRET, appUrl: APP_URL, port: 0, host: '127.0.0.1', authRateLimit, trustedProxies, credentialPublicKey, aiEndpointsFile, tedTestOnly, rssTestOnly, suppressionKey: suppressionKey ?? undefined, webhookKey: webhookKey ?? undefined, tedLive, enrichment });

/** Superuser connection used only to arrange and inspect test state. */
export async function admin<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: urls.admin });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

export const reset = () =>
  admin('TRUNCATE users, sessions, accounts, verifications, instance_state, workspaces, memberships, invitations, audit_logs, jobs, job_outbox, ownership_offers, operator_audit, security_state, ai_providers, ai_credentials, ai_task_routes, ai_settings, inbox_cursor, webhook_endpoints, system_mail CASCADE');

export class Client {
  cookie = '';
  constructor(private readonly base: string) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(new URL(path, this.base), {
      method,
      headers: {
        ...(method === 'GET' ? {} : { origin: APP_URL }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = response.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  }

  signIn(email: string, password = PASSWORD) {
    return this.request('POST', '/api/auth/sign-in/email', { email, password });
  }
}

export interface Tenant {
  owner: Client;
  userId: string;
  workspaceId: string;
  email: string;
}

/** Tenant A through real first-owner setup. */
export async function setupOwner(app: App, email = 'owner-a@example.test', workspaceName = 'Tenant A'): Promise<Tenant> {
  const token = await issueBootstrapToken(app.db);
  const owner = new Client(app.url);
  const created = await owner.request('POST', '/api/v1/setup', {
    token, email, name: 'Owner A', password: PASSWORD, workspaceName,
  });
  if (created.status !== 201) throw new Error(`setup failed: ${created.status}`);
  await owner.signIn(email);
  const me = await owner.request('GET', '/api/v1/me');
  return { owner, userId: me.body.user.id, workspaceId: created.body.workspaceId, email };
}

/** Every hour of every day (G15), so that a test does not depend on when it runs. */
export const openWindow = (workspaceId: string) =>
  admin("INSERT INTO sending_windows (workspace_id, timezone, days, opens, closes) VALUES ($1, 'UTC', '{1,2,3,4,5,6,7}', '00:00', '24:00') ON CONFLICT (workspace_id) DO UPDATE SET timezone = 'UTC', days = excluded.days, opens = excluded.opens, closes = excluded.closes", [workspaceId]);

/** Invites and accepts through the public API. */
export async function addMember(app: App, inviter: Client, workspaceId: string, email: string, role: 'owner' | 'admin' | 'member') {
  const invite = await inviter.request('POST', `/api/v1/workspaces/${workspaceId}/invitations`, {
    email, role, ...(role === 'owner' ? { password: PASSWORD } : {}),
  });
  if (invite.status !== 201) throw new Error(`invite failed: ${invite.status}`);
  const client = new Client(app.url);
  const accepted = await client.request('POST', '/api/v1/invitations/accept', {
    token: invite.body.token, name: `Member ${crypto.randomUUID().slice(0, 8)}`, password: PASSWORD,
  });
  if (accepted.status !== 201) throw new Error(`accept failed: ${accepted.status}`);
  await client.signIn(email);
  const me = await client.request('GET', '/api/v1/me');
  return { client, userId: me.body.user.id as string };
}

/**
 * Tenant B is a second workspace owned by a different person who has no
 * membership in A. Created directly because one installation has one bootstrap.
 */
export async function createTenantB(app: App): Promise<Tenant> {
  const { createCredentialUser, hashPassword } = await import('@osp/auth');
  const { setContext } = await import('@osp/database');
  const email = 'owner-b@example.test';
  const workspaceId = crypto.randomUUID();
  const passwordHash = await hashPassword(PASSWORD);
  const userId = await app.db.$transaction(async (tx) => {
    const id = await createCredentialUser(tx, { email, name: 'Owner B', passwordHash });
    await setContext(tx, { userId: id, workspaceId });
    await tx.workspace.create({ data: { id: workspaceId, name: 'Tenant B' } });
    await tx.membership.create({ data: { workspaceId, userId: id, role: 'owner' } });
    return id;
  });
  const owner = new Client(app.url);
  await owner.signIn(email);
  return { owner, userId, workspaceId, email };
}
