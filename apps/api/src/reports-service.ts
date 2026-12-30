/** P06: Reports read from what was recorded, and the audit trail. Nothing is estimated and nothing is attributed. */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type Prisma, type PrismaClient, type Tx } from '@osp/database';
import { type Role } from '@osp/shared';
import { toCsv } from '@osp/shared/csv';
import { ApiError, DB, parse, requirePermission, uuid, type Actor } from './http.js';
import { audit, withLockedMembership } from './tenant-actions.js';

const day = z.iso.date();
const period = z.strictObject({ from: day.optional(), to: day.optional() });
const filters = z.strictObject({
  from: day.optional(), to: day.optional(),
  action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(),
  actorId: z.uuid().optional(),
  targetType: z.string().regex(/^[a-z_]+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.uuid().optional(),
});
const EXPORT_LIMIT = 10_000;

const range = ({ from, to }: { from?: string; to?: string }) => ({
  from: new Date(`${from ?? '1970-01-01'}T00:00:00.000Z`),
  to: to ? new Date(`${to}T23:59:59.999Z`) : new Date(),
});

@Injectable()
export class ReportsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role, workspace: string) => Promise<T>) {
    const workspace = uuid(workspaceId);
    return withLockedMembership(this.db, actor, workspace, (tx, role: Role) => fn(tx, role, workspace));
  }

  /**
   * Messages first attempted in the period, and what is known about them now. A rate is over messages the server
   * accepted; an unclear delivery is counted apart and in no denominator. There is no open or meeting tracking.
   */
  analytics(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, _, w) => {
      const { from, to } = range(parse(period, input));
      const [counted] = await tx.$queryRaw<{ report: Record<string, unknown> }[]>`SELECT outreach_report(${from},${to}) AS report`;
      const origins = await tx.$queryRaw<{ origin: string; count: number }[]>`SELECT first_origin AS origin, count(*)::int AS count FROM contacts
        WHERE workspace_id=${w}::uuid AND created_at BETWEEN ${from} AND ${to} GROUP BY first_origin ORDER BY first_origin`;
      return { from, to, ...counted!.report, contactsByFirstOrigin: origins };
    });
  }

  private rows(tx: Tx, workspaceId: string, input: z.infer<typeof filters>, take: number, after?: { createdAt: Date; id: string }) {
    const { from, to } = range(input);
    const where: Prisma.AuditLogWhereInput = {
      workspaceId, createdAt: { gte: from, lte: to }, action: input.action, actorUserId: input.actorId, targetType: input.targetType,
      ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
    };
    return tx.auditLog.findMany({ where, take, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true, action: true, actorUserId: true, targetType: true, targetId: true } });
  }

  /** The whole audit trail of the workspace, for those who manage it. */
  audit(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, role, w) => {
      requirePermission(role, 'members.manage');
      const asked = parse(filters, input);
      const after = asked.before ? await tx.auditLog.findFirst({ where: { workspaceId: w, id: asked.before }, select: { createdAt: true, id: true } }) : undefined;
      if (after === null) throw new ApiError(422, 'validation_failed', 'Invalid fields: before');
      const found = await this.rows(tx, w, asked, asked.limit + 1, after);
      return { items: found.slice(0, asked.limit), next: found.length > asked.limit ? found[asked.limit - 1]!.id : null };
    });
  }

  exportAudit(actor: Actor, workspaceId: string, input: unknown) {
    return this.locked(actor, workspaceId, async (tx, role, w) => {
      requirePermission(role, 'members.manage');
      const found = await this.rows(tx, w, parse(filters, input), EXPORT_LIMIT + 1);
      await audit(tx, w, actor.id, 'audit.exported', 'workspace', w);
      const csv = toCsv(['at', 'action', 'actor_id', 'target_type', 'target_id'], found.slice(0, EXPORT_LIMIT).map((r) => [r.createdAt.toISOString(), r.action, r.actorUserId, r.targetType, r.targetId]));
      return { csv, cutAt: found.length > EXPORT_LIMIT ? EXPORT_LIMIT : null };
    });
  }
}
