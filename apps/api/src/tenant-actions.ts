import { verifyUserPassword } from '@osp/auth';
import { enterWorkspace, withContext, type PrismaClient, type Tx } from '@osp/database';
import { ROLES, ROLE_PERMISSION, can, type Permission, type Role } from '@osp/shared';
import { ApiError, notFound, requirePermission, type Actor, type PasswordAttemptLimiter } from './http.js';

export async function audit(
  tx: Tx,
  workspaceId: string,
  actorUserId: string,
  action: string,
  targetType: string,
  targetId: string,
): Promise<void> {
  await tx.auditLog.create({ data: { workspaceId, actorUserId, action, targetType, targetId } });
}

export async function lockWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM workspaces WHERE id = ${workspaceId}::uuid FOR UPDATE`;
}

export async function bindSession(tx: Tx, actor: Pick<Actor, 'id' | 'sessionId'>): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${actor.id}, 1))`;
  await assertLiveSession(tx, actor);
}

async function assertLiveSession(tx: Tx, actor: Pick<Actor, 'id' | 'sessionId'>): Promise<void> {
  const live = await tx.session.count({ where: { id: actor.sessionId, userId: actor.id, expiresAt: { gt: new Date() } } });
  if (!live) throw new ApiError(401, 'unauthenticated', 'Sign in required');
}

export function asActor<T>(db: PrismaClient, actor: Actor, fn: (tx: Tx) => Promise<T>, timeoutMs?: number): Promise<T> {
  return withContext(
    db,
    { userId: actor.id },
    async (tx) => {
      await bindSession(tx, actor);
      return fn(tx);
    },
    timeoutMs,
  );
}

function asMember<T>(
  db: PrismaClient,
  actor: Actor,
  workspaceId: string,
  fn: (tx: Tx, role: Role) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  return asActor(db, actor, async (tx) => fn(tx, await enterWorkspace(tx, actor.id, workspaceId)), timeoutMs);
}

export function withLockedMembership<T>(
  db: PrismaClient,
  actor: Actor,
  workspaceId: string,
  fn: (tx: Tx, role: Role) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  return asMember(db, actor, workspaceId, async (tx) => {
    await lockWorkspace(tx, workspaceId);
    await assertLiveSession(tx, actor);
    const mine = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actor.id } } });
    if (!mine) throw notFound();
    return fn(tx, mine.role);
  }, timeoutMs);
}

export function withManager<T>(
  db: PrismaClient,
  actor: Actor,
  workspaceId: string,
  permission: Permission,
  fn: (tx: Tx, role: Role) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  return withLockedMembership(db, actor, workspaceId, (tx, mine) => {
    requirePermission(mine, permission);
    return fn(tx, mine);
  }, timeoutMs);
}

export async function confirmPassword(
  tx: Tx,
  limiter: PasswordAttemptLimiter,
  userId: string,
  password: string | undefined,
): Promise<void> {
  if (!password) throw new ApiError(422, 'validation_failed', 'Enter your password');
  limiter.take(userId);
  if (!(await verifyUserPassword(tx, userId, password))) {
    throw new ApiError(403, 'password_incorrect', 'That password is not correct');
  }
  limiter.clear(userId);
}

export async function revokeLostAuthority(tx: Tx, workspaceId: string, userId: string, next: Role | null): Promise<void> {
  const revoked = { revokedAt: new Date() };
  const lost = ROLES.filter((role) => !next || !can(next, ROLE_PERMISSION[role]));
  await tx.invitation.updateMany({
    where: { workspaceId, createdById: userId, role: { in: lost }, acceptedAt: null, revokedAt: null },
    data: revoked,
  });
  const offers = [{ userId }, ...(next === 'owner' ? [] : [{ createdById: userId }])];
  await tx.ownershipOffer.updateMany({
    where: { workspaceId, OR: offers, acceptedAt: null, revokedAt: null },
    data: revoked,
  });
}
