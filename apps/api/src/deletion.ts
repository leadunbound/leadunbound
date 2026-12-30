/**
 * SF-02C: while a deletion is pending the workspace is read only. What removes, stops or blocks is still allowed, so
 * people can leave, revoke access and protect addresses.
 */
import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { withContext, type PrismaClient, type Tx } from '@osp/database';
import type { Request } from 'express';
import { ApiError, DB, type Actor } from './http.js';

const SCOPED = '/api/v1/workspaces/:id';
const STILL_ALLOWED = /^\/(suppressions$|deletion\/)|\/(revoke|cancel|pause)$/;

export const deletionPending = () => new ApiError(409, 'deletion_pending', 'This workspace is being deleted and is read only');

export async function isBeingDeleted(tx: Tx, workspaceId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`SELECT workspace_deletion_pending(${workspaceId}::uuid) AS pending`;
  return row?.pending === true;
}

@Injectable()
export class ReadOnlyWhileDeleting implements NestInterceptor {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<Request & { actor?: Actor }>();
    const path = (request.route as { path?: string } | undefined)?.path ?? '';
    const id = String(request.params.id ?? '');
    const { actor, method } = request;
    if (!actor || ['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(method) || !path.startsWith(SCOPED)) return next.handle();
    if (STILL_ALLOWED.test(path.slice(SCOPED.length)) || !/^[0-9a-f-]{36}$/i.test(id)) return next.handle();
    // Only a member learns that a deletion is pending; anyone else gets the usual answer.
    const pending = await withContext(this.db, { userId: actor.id }, async (tx) =>
      (await tx.membership.count({ where: { workspaceId: id, userId: actor.id } })) > 0 && isBeingDeleted(tx, id));
    if (pending) throw deletionPending();
    return next.handle();
  }
}
