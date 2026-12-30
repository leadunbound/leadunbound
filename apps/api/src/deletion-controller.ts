import { Body, Controller, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import type { PrismaClient, Tx } from '@osp/database';
import { z } from 'zod';
import { ApiError, CurrentActor, DB, PasswordAttemptLimiter, SessionGuard, parse, uuid, type Actor } from './http.js';
import { audit, confirmPassword, withManager } from './tenant-actions.js';

export async function deletionState(tx: Tx, workspaceId: string, actorId: string) {
  const row = await tx.workspaceDeletion.findUnique({ where: { workspaceId } });
  if (!row) return null;
  const others = await tx.membership.count({ where: { workspaceId, role: 'owner', userId: { not: row.requestedBy } } });
  return {
    purgeAfter: row.purgeAfter,
    approvalRequired: others > 0,
    approved: row.approvedBy !== null,
    requestedByMe: row.requestedBy === actorId,
  };
}

@Controller('api/v1/workspaces/:id/deletion')
@UseGuards(SessionGuard)
export class DeletionController {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(PasswordAttemptLimiter) private readonly passwords: PasswordAttemptLimiter,
  ) {}

  @Post('approve')
  @HttpCode(200)
  approve(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    const workspaceId = uuid(id);
    return withManager(this.db, actor, workspaceId, 'workspace.delete', async (tx) => {
      const input = parse(z.strictObject({ password: z.string().max(200).optional() }), body);
      const row = await tx.workspaceDeletion.findUnique({ where: { workspaceId } });
      if (!row) throw new ApiError(409, 'no_deletion_pending', 'No deletion is pending');
      if (row.requestedBy === actor.id) throw new ApiError(409, 'own_request', 'Another Owner has to approve your request');
      await confirmPassword(tx, this.passwords, actor.id, input.password);
      // Only this column is writable; the database sets the time.
      await tx.$executeRaw`UPDATE workspace_deletions SET approved_by = ${actor.id} WHERE workspace_id = ${workspaceId}::uuid`;
      await audit(tx, workspaceId, actor.id, 'workspace.deletion_approved', 'workspace', workspaceId);
      return deletionState(tx, workspaceId, actor.id);
    });
  }

  @Post('cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('id') id: string) {
    const workspaceId = uuid(id);
    return withManager(this.db, actor, workspaceId, 'workspace.delete', async (tx) => {
      const gone = await tx.workspaceDeletion.deleteMany({ where: { workspaceId } });
      if (!gone.count) throw new ApiError(409, 'no_deletion_pending', 'No deletion is pending');
      await audit(tx, workspaceId, actor.id, 'workspace.deletion_cancelled', 'workspace', workspaceId);
      return { status: 'cancelled' };
    });
  }
}
