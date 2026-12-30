import type { Prisma, PrismaClient, Role } from './generated/client.js';

export type Tx = Prisma.TransactionClient;

export interface DbContext {
  userId?: string;
  workspaceId?: string;
  invitationHash?: string;
}

export class NotAMemberError extends Error {
  constructor() {
    super('Not a member of this workspace');
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Sets row-level security variables for the current transaction only (set_config is_local = true). */
export async function setContext(tx: Tx, context: DbContext): Promise<void> {
  if (context.workspaceId !== undefined) {
    if (!UUID.test(context.workspaceId)) throw new NotAMemberError();
    await tx.$executeRaw`SELECT set_config('app.workspace_id', ${context.workspaceId}, true)`;
  }
  if (context.userId !== undefined) {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${context.userId}, true)`;
  }
  if (context.invitationHash !== undefined) {
    await tx.$executeRaw`SELECT set_config('app.invitation_hash', ${context.invitationHash}, true)`;
  }
}

export function withContext<T>(db: PrismaClient, context: DbContext, fn: (tx: Tx) => Promise<T>, timeoutMs?: number): Promise<T> {
  return db.$transaction(async (tx) => {
    await setContext(tx, context);
    return fn(tx);
  }, { isolationLevel: 'ReadCommitted', ...(timeoutMs ? { timeout: timeoutMs } : {}) });
}

/**
 * Tenant entry point for user requests. The workspace context is set only after
 * the authenticated user's membership has been read in the same transaction.
 */
export function withMembership<T>(
  db: PrismaClient,
  userId: string,
  workspaceId: string,
  fn: (tx: Tx, role: Role) => Promise<T>,
): Promise<T> {
  return withContext(db, { userId }, async (tx) => fn(tx, await enterWorkspace(tx, userId, workspaceId)));
}

export async function enterWorkspace(tx: Tx, userId: string, workspaceId: string): Promise<Role> {
  if (!UUID.test(workspaceId)) throw new NotAMemberError();
  const membership = await tx.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  if (!membership) throw new NotAMemberError();
  await setContext(tx, { workspaceId });
  return membership.role;
}

/** Refuses to start a service with a database role that could ignore row-level security. */
export async function assertRuntimeRole(db: PrismaClient): Promise<void> {
  const [row] = await db.$queryRaw<{ unsafe: boolean }[]>`
    SELECT (r.rolsuper OR r.rolbypassrls OR EXISTS (
      SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND pg_has_role(current_user, t.tableowner, 'MEMBER')
    )) AS unsafe
    FROM pg_roles r WHERE r.rolname = current_user`;
  if (!row || row.unsafe) {
    throw new Error('Refusing to start: the runtime database role can bypass row-level security');
  }
}
