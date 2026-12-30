import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  SetupError,
  completeSetup,
  createCredentialUser,
  hashPassword,
  hashToken,
  isSetupRequired,
  newToken,
  normalizeEmail,
  type Auth,
} from '@osp/auth';
import { Prisma, setContext, withContext, type PrismaClient } from '@osp/database';
import { DEMO_JOB_TYPE, ROLES, ROLE_PERMISSION, SOURCE_FETCH_JOBS, WEBSITE_FETCH_JOB, can, type Role } from '@osp/shared';
import {
  AUTH,
  ApiError,
  CurrentActor,
  DB,
  PasswordAttemptLimiter,
  SessionGuard,
  TokenRateLimitGuard,
  notFound,
  parse,
  requirePermission,
  uuid,
  type Actor,
} from './http.js';
import {
  asActor,
  audit,
  bindSession,
  confirmPassword,
  lockWorkspace,
  revokeLostAuthority,
  withLockedMembership,
  withManager,
} from './tenant-actions.js';
import { deletionState } from './deletion-controller.js';
import { deletionPending, isBeingDeleted } from './deletion.js';

const name = z.string().trim().min(1).max(100);
const email = z.email().max(254);
const password = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
const role = z.enum(ROLES);

const SAFEGUARDS = [
  'sessions_guard_epoch', 'sessions_order_revocation', 'memberships_guard_owner', 'memberships_keep_owner',
  'memberships_not_while_deleting', 'workspace_deletions_guard', 'workspace_deletions_record',
];

@Controller('api/v1/health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      // Also fails when migrations have not been applied.
      await this.db.instanceState.count();
      // R-08: a schema restored or rolled back by hand can lack the triggers that enforce ownership and revocation.
      const [found] = await this.db.$queryRaw<{ present: number }[]>`
        SELECT count(*)::int AS present FROM pg_trigger WHERE tgenabled <> 'D' AND tgname = ANY(${SAFEGUARDS}::text[])`;
      if (found?.present !== SAFEGUARDS.length) throw new Error('A safeguard is missing');
    } catch {
      throw new ApiError(503, 'not_ready', 'Database is not ready');
    }
    return { status: 'ok' };
  }
}

@Controller('api/v1/setup')
export class SetupController {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  @Get()
  async status() {
    return { required: await isSetupRequired(this.db) };
  }

  @Post()
  @UseGuards(TokenRateLimitGuard)
  async create(@Body() body: unknown) {
    const input = parse(
      z.strictObject({ token: z.string().min(1).max(200), email, name, password, workspaceName: name }),
      body,
    );
    try {
      const { workspaceId } = await completeSetup(this.db, input);
      return { workspaceId };
    } catch (error) {
      if (error instanceof SetupError) throw new ApiError(403, 'setup_rejected', error.message);
      throw error;
    }
  }
}

@Controller('api/v1/me')
@UseGuards(SessionGuard)
export class MeController {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  @Get()
  async me(@CurrentActor() actor: Actor) {
    const memberships = await asActor(this.db, actor, (tx) =>
      tx.membership.findMany({ where: { userId: actor.id }, include: { workspace: { include: { deletion: true } } }, orderBy: { createdAt: 'asc' } }),
    );
    return {
      user: { id: actor.id, email: actor.email, name: actor.name },
      workspaces: memberships.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role,
        deletionAt: m.workspace.deletion?.purgeAfter ?? null,
      })),
    };
  }
}

@Controller('api/v1/workspaces')
@UseGuards(SessionGuard)
export class WorkspacesController {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(PasswordAttemptLimiter) private readonly passwords: PasswordAttemptLimiter,
  ) {}

  @Get()
  async list(@CurrentActor() actor: Actor) {
    const memberships = await asActor(this.db, actor, (tx) =>
      tx.membership.findMany({ where: { userId: actor.id }, include: { workspace: true } }),
    );
    return { items: memberships.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role })) };
  }

  @Post()
  async create(@CurrentActor() actor: Actor, @Body() body: unknown) {
    const input = parse(z.strictObject({ name }), body);
    const id = randomUUID();
    await asActor(this.db, actor, async (tx) => {
      const owned = await tx.membership.count({ where: { userId: actor.id, role: 'owner' } });
      if (!owned) throw new ApiError(403, 'forbidden', 'Only an owner can create another workspace');
      await setContext(tx, { workspaceId: id });
      await tx.workspace.create({ data: { id, name: input.name } });
      await tx.membership.create({ data: { workspaceId: id, userId: actor.id, role: 'owner' } });
      await audit(tx, id, actor.id, 'workspace.created', 'workspace', id);
    });
    return { id, name: input.name, role: 'owner' };
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return withLockedMembership(this.db, actor, uuid(id), async (tx, mine) => {
      const workspace = await tx.workspace.findUniqueOrThrow({ where: { id } });
      return { id: workspace.id, name: workspace.name, role: mine, deletion: await deletionState(tx, id, actor.id) };
    });
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return withManager(this.db, actor, uuid(id), 'workspace.update', async (tx, mine) => {
      const input = parse(z.strictObject({ name }), body);
      await tx.workspace.update({ where: { id }, data: { name: input.name } });
      await audit(tx, id, actor.id, 'workspace.updated', 'workspace', id);
      return { id, name: input.name, role: mine };
    });
  }

  /** Schedules the deletion; the worker purges seven days later (ADR-032 D2). */
  @Delete(':id')
  @HttpCode(202)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    const workspaceId = uuid(id);
    return withManager(this.db, actor, workspaceId, 'workspace.delete', async (tx) => {
      const input = parse(z.strictObject({ confirmName: z.string(), password: z.string().max(200).optional() }), body);
      const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
      if (input.confirmName !== workspace.name) {
        throw new ApiError(422, 'validation_failed', 'Workspace name does not match');
      }
      if (await isBeingDeleted(tx, workspaceId)) throw deletionPending();
      // Without an owned workspace an owner could never create another one. The
      // per-user lock stops two concurrent requests from each counting the other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.id}, 0))`;
      const owned = await tx.membership.findMany({ where: { userId: actor.id, role: 'owner' }, select: { workspaceId: true } });
      let staying = false;
      for (const other of owned) {
        if (other.workspaceId !== workspaceId && !(await isBeingDeleted(tx, other.workspaceId))) staying = true;
      }
      if (!staying) throw new ApiError(409, 'last_workspace', 'You cannot delete the only workspace you own');
      await confirmPassword(tx, this.passwords, actor.id, input.password);
      // The database sets the requester and the date.
      await tx.workspaceDeletion.create({ data: { workspaceId, requestedBy: actor.id, purgeAfter: new Date() } });
      await audit(tx, workspaceId, actor.id, 'workspace.deletion_requested', 'workspace', workspaceId);
      return { status: 'pending', ...(await deletionState(tx, workspaceId, actor.id)) };
    });
  }

  @Get(':id/members')
  members(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return withLockedMembership(this.db, actor, uuid(id), async (tx, mine) => {
      const rows = await tx.membership.findMany({
        where: { workspaceId: id },
        include: { user: { select: { name: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const all = can(mine, 'members.emails.read');
      return {
        items: rows.map((m) => ({
          userId: m.userId,
          role: m.role,
          name: m.user.name,
          ...(all || m.userId === actor.id ? { email: m.user.email } : {}),
        })),
      };
    });
  }

  @Patch(':id/members/:userId')
  changeRole(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string, @Body() body: unknown) {
    return this.changeMember(actor, uuid(id), userId, parse(z.strictObject({ role }), body).role);
  }

  @Delete(':id/members/:userId')
  @HttpCode(204)
  async removeMember(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string) {
    await this.changeMember(actor, uuid(id), userId, null);
  }

  @Delete(':id/membership')
  @HttpCode(204)
  async leave(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.changeMember(actor, uuid(id), actor.id, null);
  }

  private changeMember(actor: Actor, workspaceId: string, userId: string, next: Role | null) {
    return withLockedMembership(this.db, actor, workspaceId, async (tx, mine) => {
      const self = userId === actor.id;
      if (!self) requirePermission(mine, 'members.manage');
      const key = { workspaceId_userId: { workspaceId, userId } };
      const target = await tx.membership.findUnique({ where: key });
      if (!target) throw notFound();
      if (self) {
        if (next && ROLES.indexOf(next) < ROLES.indexOf(target.role)) {
          throw new ApiError(403, 'forbidden', 'You cannot raise your own role');
        }
      } else {
        if (target.role === 'owner') {
          throw new ApiError(403, 'owner_protected', 'Only an owner can end their own ownership');
        }
        requirePermission(mine, ROLE_PERMISSION[target.role]);
        if (next) requirePermission(mine, ROLE_PERMISSION[next]);
        if (next === 'owner') {
          throw new ApiError(409, 'ownership_requires_offer', 'Offer ownership instead; the person has to accept it');
        }
      }
      if (next === target.role) return { userId, role: next };
      if (target.role === 'owner') {
        const owners = await tx.membership.count({ where: { workspaceId, role: 'owner' } });
        if (owners <= 1) throw new ApiError(409, 'last_owner', 'A workspace must keep at least one owner');
      }
      await revokeLostAuthority(tx, workspaceId, userId, next);
      if (next) await tx.membership.update({ where: key, data: { role: next } });
      else await tx.membership.delete({ where: key });
      const action = next ? `member.role.${next}` : self ? 'member.left' : 'member.removed';
      await audit(tx, workspaceId, actor.id, action, 'user', userId);
      return { userId, role: next };
    });
  }

  @Get(':id/invitations')
  invitations(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return withManager(this.db, actor, uuid(id), 'members.manage', async (tx, mine) => {
      const items = await tx.invitation.findMany({
        where: {
          workspaceId: id,
          role: { in: ROLES.filter((r) => can(mine, ROLE_PERMISSION[r])) },
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true, email: true, role: true, expiresAt: true },
      });
      return { items };
    });
  }

  @Post(':id/invitations')
  invite(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return withManager(this.db, actor, uuid(id), 'members.manage', async (tx, mine) => {
      const input = parse(z.strictObject({ email, role, password: z.string().max(PASSWORD_MAX).optional() }), body);
      requirePermission(mine, ROLE_PERMISSION[input.role]);
      if (input.role === 'owner') await confirmPassword(tx, this.passwords, actor.id, input.password);
      const address = normalizeEmail(input.email);
      const existing = await tx.membership.count({ where: { workspaceId: id, user: { email: address } } });
      if (existing) throw new ApiError(409, 'already_member', 'That person is already a member');
      const pending = { workspaceId: id, email: address, acceptedAt: null, revokedAt: null };
      const others = await tx.invitation.findMany({ where: { ...pending, expiresAt: { gt: new Date() } }, select: { role: true } });
      if (others.some((other) => !can(mine, ROLE_PERMISSION[other.role]))) {
        throw new ApiError(409, 'invitation_pending', 'A pending invitation for that address cannot be replaced by your role');
      }
      await tx.invitation.updateMany({ where: pending, data: { revokedAt: new Date() } });
      const token = newToken();
      const invitation = await tx.invitation.create({
        data: {
          workspaceId: id,
          email: address,
          role: input.role,
          tokenHash: hashToken(token),
          createdById: actor.id,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
      });
      await audit(tx, id, actor.id, 'invitation.created', 'invitation', invitation.id);
      // Shown once. Phase 01 sends no e-mail; the inviter passes the link on.
      return { id: invitation.id, email: address, role: input.role, expiresAt: invitation.expiresAt, token };
    });
  }

  @Delete(':id/invitations/:invitationId')
  @HttpCode(204)
  async revoke(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('invitationId') invitationId: string) {
    await withManager(this.db, actor, uuid(id), 'members.manage', async (tx, mine) => {
      const target = await tx.invitation.findFirst({ where: { id: uuid(invitationId), workspaceId: id } });
      if (!target) throw notFound();
      requirePermission(mine, ROLE_PERMISSION[target.role]);
      await tx.invitation.update({ where: { id: target.id }, data: { revokedAt: new Date() } });
      await audit(tx, id, actor.id, 'invitation.revoked', 'invitation', target.id);
    });
  }

  @Post(':id/jobs/demo')
  async demoJob(@CurrentActor() actor: Actor, @Param('id') id: string, @Headers('idempotency-key') header?: string) {
    const workspaceId = uuid(id);
    const idempotencyKey = header === undefined ? randomUUID() : parse(z.string().min(1).max(100), header);
    const where = { workspaceId_idempotencyKey: { workspaceId, idempotencyKey } };
    const create = () =>
      withLockedMembership(this.db, actor, workspaceId, async (tx, mine) => {
        requirePermission(mine, 'jobs.demo');
        const existing = await tx.job.findUnique({ where });
        if (existing) return { id: existing.id, status: existing.status, demo: true };
        const job = await tx.job.create({
          data: { workspaceId, type: DEMO_JOB_TYPE, idempotencyKey, createdById: actor.id },
        });
        // Transactional outbox: the worker publishes to the queue after commit.
        await tx.jobOutbox.create({ data: { jobId: job.id, workspaceId } });
        return { id: job.id, status: job.status, demo: true };
      });
    try {
      return await create();
    } catch (error) {
      // Two requests with the same key: the loser reads the winner's job.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return create();
      throw error;
    }
  }

  @Get(':id/jobs/:jobId')
  job(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('jobId') jobId: string) {
    return withLockedMembership(this.db, actor, uuid(id), async (tx) => {
      const job = await tx.job.findFirst({ where: { id: uuid(jobId), workspaceId: id } });
      if (!job) throw notFound();
      // The fetched page text is only for the analysis; this read reports the job.
      const result = job.type === WEBSITE_FETCH_JOB ? null : job.result;
      return { id: job.id, status: job.status, result, error: job.error, demo: !SOURCE_FETCH_JOBS.includes(job.type) && job.type !== WEBSITE_FETCH_JOB };
    });
  }
}

@Controller('api/v1/invitations')
export class InvitationAcceptController {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  @Post('accept')
  @UseGuards(TokenRateLimitGuard)
  async accept(@Body() body: unknown, @Req() request: Request) {
    const input = parse(
      z.strictObject({ token: z.string().min(1).max(200), name: name.optional(), password: password.optional() }),
      body,
    );
    const invitationHash = hashToken(input.token);
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    const passwordHash = input.password ? await hashPassword(input.password) : undefined;
    const invalid = () => new ApiError(403, 'invitation_rejected', 'Invalid or expired invitation');

    return withContext(this.db, { invitationHash }, async (tx) => {
      const invitation = await tx.invitation.findUnique({ where: { tokenHash: invitationHash } });
      if (!invitation) throw invalid();
      const { workspaceId } = invitation;
      if (session && session.user.email === invitation.email) {
        await bindSession(tx, { id: session.user.id, sessionId: session.session.id });
      }
      await setContext(tx, { workspaceId });
      await lockWorkspace(tx, workspaceId);
      if (session && session.user.email === invitation.email) {
        await bindSession(tx, { id: session.user.id, sessionId: session.session.id });
      }
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) throw invalid();
      if (await isBeingDeleted(tx, workspaceId)) throw deletionPending();
      // An invitation is only as good as its sender's current authority.
      const sender = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: invitation.createdById } },
      });
      if (!sender || !can(sender.role, ROLE_PERMISSION[invitation.role])) throw invalid();

      const user = await tx.user.findUnique({ where: { email: invitation.email } });
      let userId: string;
      if (user) {
        // An existing account must prove it is that account; the link alone is not enough.
        if (session?.user.id !== user.id) {
          throw new ApiError(409, 'sign_in_required', 'Sign in as the invited address, then open the link again');
        }
        userId = user.id;
      } else {
        if (!input.name || !passwordHash) {
          throw new ApiError(422, 'account_details_required', 'Name and password are required');
        }
        userId = await createCredentialUser(tx, { email: invitation.email, name: input.name, passwordHash });
      }
      await setContext(tx, { userId });
      await tx.membership.create({ data: { workspaceId, userId, role: invitation.role } });
      await audit(tx, workspaceId, userId, 'invitation.accepted', 'invitation', invitation.id);
      return { workspaceId, email: invitation.email };
    });
  }
}
