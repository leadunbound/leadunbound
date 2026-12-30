import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { setContext, type PrismaClient, type Tx } from '@osp/database';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export const CLIENT_IP_HEADER = 'x-osp-client-ip';

export interface AuthConfig {
  secret: string;
  appUrl: string;
  /** Disabled only by tests that sign in repeatedly. */
  rateLimit?: boolean;
}

const attemptEpoch = new AsyncLocalStorage<number>();

export async function asAuthenticationAttempt<T>(db: PrismaClient, fn: () => Promise<T>): Promise<T> {
  const state = await db.securityState.findUnique({ where: { id: 1 } });
  return attemptEpoch.run(state?.epoch ?? 0, fn);
}

export function createAuth(db: PrismaClient, config: AuthConfig) {
  if (config.secret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
  return betterAuth({
    appName: 'LeadUnbound',
    baseURL: config.appUrl,
    basePath: '/api/auth',
    secret: config.secret,
    trustedOrigins: [config.appUrl],
    database: prismaAdapter(db, { provider: 'postgresql', transaction: true }),
    // Accounts are created only by first-owner setup and invitation acceptance.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      additionalFields: { authEpoch: { type: 'number', required: false, input: false, returned: false } },
    },
    databaseHooks: {
      session: {
        create: { before: async (session) => ({ data: { ...session, authEpoch: attemptEpoch.getStore() ?? 0 } }) },
      },
    },
    rateLimit: {
      enabled: config.rateLimit ?? true,
      window: 60,
      max: 300,
      customRules: { '/sign-in/email': { window: 60, max: 10 } },
    },
    advanced: {
      useSecureCookies: config.appUrl.startsWith('https://'),
      // Resolved by the API from the socket or a configured proxy; never taken from the client.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface NewUser {
  email: string;
  name: string;
  passwordHash: string;
}

/** Writes the same rows Better Auth's e-mail/password sign-up would, inside the caller's transaction. */
export async function createCredentialUser(tx: Tx, user: NewUser): Promise<string> {
  const id = randomUUID();
  await tx.user.create({ data: { id, email: normalizeEmail(user.email), name: user.name } });
  await tx.account.create({
    data: { id: randomUUID(), userId: id, accountId: id, providerId: 'credential', password: user.passwordHash },
  });
  return id;
}

export async function verifyUserPassword(tx: Tx, userId: string, password: string): Promise<boolean> {
  const account = await tx.account.findFirst({ where: { userId, providerId: 'credential' }, select: { password: true } });
  if (!account?.password) return false;
  return verifyPassword({ hash: account.password, password });
}

export class SetupError extends Error {}

/** Operator action (CLI): issues a new one-time first-owner token, replacing any earlier one. */
export async function issueBootstrapToken(db: PrismaClient, ttlMinutes = 60): Promise<string> {
  const token = newToken();
  const data = {
    bootstrapTokenHash: hashToken(token),
    bootstrapExpiresAt: new Date(Date.now() + ttlMinutes * 60_000),
  };
  await db.$transaction(async (tx) => {
    const state = await tx.instanceState.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: {} });
    if (state.initializedAt || (await tx.user.count()) > 0) {
      throw new SetupError('This installation already has an owner');
    }
    await tx.instanceState.update({ where: { id: 1 }, data });
  }, { isolationLevel: 'ReadCommitted' });
  return token;
}

export async function isSetupRequired(db: PrismaClient): Promise<boolean> {
  const state = await db.instanceState.findUnique({ where: { id: 1 } });
  return !state?.initializedAt;
}

export interface SetupInput {
  token: string;
  email: string;
  name: string;
  password: string;
  workspaceName: string;
}

/** Consumes the token and creates the first owner and workspace in one transaction. */
export async function completeSetup(db: PrismaClient, input: SetupInput) {
  const passwordHash = await hashPassword(input.password);
  const workspaceId = randomUUID();
  return db.$transaction(async (tx) => {
    // The conditional update locks the row, so concurrent attempts cannot both succeed.
    const claimed = await tx.instanceState.updateMany({
      where: {
        id: 1,
        initializedAt: null,
        bootstrapTokenHash: hashToken(input.token),
        bootstrapExpiresAt: { gt: new Date() },
      },
      data: { initializedAt: new Date(), bootstrapTokenHash: null, bootstrapExpiresAt: null },
    });
    if (claimed.count !== 1 || (await tx.user.count()) > 0) {
      throw new SetupError('Invalid or expired setup token');
    }
    const userId = await createCredentialUser(tx, { email: input.email, name: input.name, passwordHash });
    await setContext(tx, { userId, workspaceId });
    await tx.workspace.create({ data: { id: workspaceId, name: input.workspaceName } });
    await tx.membership.create({ data: { workspaceId, userId, role: 'owner' } });
    await tx.auditLog.create({
      data: { workspaceId, actorUserId: userId, action: 'instance.setup', targetType: 'workspace', targetId: workspaceId },
    });
    return { userId, workspaceId };
  }, { isolationLevel: 'ReadCommitted' });
}

export { hashPassword };
