import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PASSWORD_MAX } from '@osp/auth';
import type { PrismaClient } from '@osp/database';
import { can } from '@osp/shared';
import {
  ApiError,
  CurrentActor,
  DB,
  PasswordAttemptLimiter,
  SessionGuard,
  notFound,
  parse,
  uuid,
  type Actor,
} from './http.js';
import { audit, confirmPassword, withLockedMembership, withManager } from './tenant-actions.js';

const OFFER_DAYS = 7;
const open = () => ({ acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } });

@Controller('api/v1/workspaces/:id/ownership-offers')
@UseGuards(SessionGuard)
export class OwnershipController {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(PasswordAttemptLimiter) private readonly passwords: PasswordAttemptLimiter,
  ) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return withLockedMembership(this.db, actor, uuid(id), async (tx, mine) => {
      const name = { include: { user: { select: { name: true } } } };
      const offers = await tx.ownershipOffer.findMany({
        where: { workspaceId: id, ...open(), ...(can(mine, 'ownership.manage') ? {} : { userId: actor.id }) },
        include: { recipient: name, creator: name },
        orderBy: { createdAt: 'asc' },
      });
      return {
        items: offers.map((offer) => ({
          id: offer.id,
          userId: offer.userId,
          name: offer.recipient.user.name,
          offeredBy: offer.creator.user.name,
          expiresAt: offer.expiresAt,
        })),
      };
    });
  }

  @Post()
  offer(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return withManager(this.db, actor, uuid(id), 'ownership.manage', async (tx) => {
      const input = parse(z.strictObject({ userId: z.string().min(1).max(100), password: z.string().max(PASSWORD_MAX) }), body);
      const target = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: id, userId: input.userId } },
      });
      if (!target) throw notFound();
      if (target.role === 'owner') throw new ApiError(409, 'already_owner', 'That person is already an owner');
      await confirmPassword(tx, this.passwords, actor.id, input.password);
      await tx.ownershipOffer.updateMany({
        where: { workspaceId: id, userId: input.userId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const offer = await tx.ownershipOffer.create({
        data: {
          workspaceId: id,
          userId: input.userId,
          createdById: actor.id,
          expiresAt: new Date(Date.now() + OFFER_DAYS * 86_400_000),
        },
      });
      await audit(tx, id, actor.id, 'ownership.offered', 'user', input.userId);
      return { id: offer.id, userId: offer.userId, expiresAt: offer.expiresAt };
    });
  }

  @Post(':offerId/accept')
  @HttpCode(200)
  accept(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('offerId') offerId: string) {
    return withLockedMembership(this.db, actor, uuid(id), async (tx) => {
      const offer = await tx.ownershipOffer.findFirst({
        where: { id: uuid(offerId), workspaceId: id, userId: actor.id, ...open() },
      });
      if (!offer) throw notFound();
      const sender = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: id, userId: offer.createdById } },
      });
      if (!sender || !can(sender.role, 'ownership.manage')) throw notFound();
      await tx.ownershipOffer.update({ where: { id: offer.id }, data: { acceptedAt: new Date() } });
      await tx.membership.update({
        where: { workspaceId_userId: { workspaceId: id, userId: actor.id } },
        data: { role: 'owner' },
      });
      await audit(tx, id, actor.id, 'ownership.accepted', 'user', actor.id);
      return { userId: actor.id, role: 'owner' };
    });
  }

  @Delete(':offerId')
  @HttpCode(204)
  async withdraw(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('offerId') offerId: string) {
    await withLockedMembership(this.db, actor, uuid(id), async (tx, mine) => {
      const offer = await tx.ownershipOffer.findFirst({ where: { id: uuid(offerId), workspaceId: id, ...open() } });
      if (!offer || (offer.userId !== actor.id && !can(mine, 'ownership.manage'))) throw notFound();
      await tx.ownershipOffer.update({ where: { id: offer.id }, data: { revokedAt: new Date() } });
      const action = offer.userId === actor.id ? 'ownership.declined' : 'ownership.offer_withdrawn';
      await audit(tx, id, actor.id, action, 'user', offer.userId);
    });
  }
}
