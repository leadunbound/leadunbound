/**
 * G2: password change, password reset and email verification. A link's token is 256 random bits, kept as a hash, used
 * once. Reset answers the same whether or not the address has an account.
 */
import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { hashPassword, hashToken, newToken, normalizeEmail, PASSWORD_MAX, PASSWORD_MIN, verifyUserPassword } from '@osp/auth';
import type { PrismaClient, Tx } from '@osp/database';
import { ApiError, CurrentActor, DB, parse, PasswordAttemptLimiter, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

const password = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
const token = z.string().min(20).max(200);
const LIFETIME_MS = 30 * 60_000;
/** Links one account can be sent within a lifetime. */
const PER_ACCOUNT = 3;

type Kind = 'password_reset' | 'email_verification';

const invalidLink = () => new ApiError(400, 'link_invalid', 'This link is not valid or has expired');
const key = (kind: Kind, value: string) => `${kind}:${hashToken(value)}`;

/** Replaces the account's earlier link of this kind and queues the mail, unless it has had its share. */
async function issue(db: PrismaClient, kind: Kind, user: { id: string }): Promise<void> {
  const secret = newToken();
  const expiresAt = new Date(Date.now() + LIFETIME_MS);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${user.id}, 3))::text`;
    // Replaced links stay, expired, so that they count towards the share.
    const recent = await tx.verification.count({ where: { value: user.id, identifier: { startsWith: `${kind}:` }, createdAt: { gt: new Date(Date.now() - LIFETIME_MS) } } });
    if (recent >= PER_ACCOUNT) return;
    await tx.verification.deleteMany({ where: { value: user.id, createdAt: { lte: new Date(Date.now() - LIFETIME_MS) } } });
    await tx.verification.updateMany({ where: { value: user.id, identifier: { startsWith: `${kind}:` } }, data: { expiresAt: new Date(0) } });
    await tx.verification.create({ data: { id: randomUUID(), identifier: key(kind, secret), value: user.id, expiresAt } });
    // No RETURNING: the API role may not read this table.
    await tx.$executeRaw`INSERT INTO system_mail (user_id, kind, token, expires_at) VALUES (${user.id}, ${kind}, ${secret}, ${expiresAt})`;
  }, { isolationLevel: 'ReadCommitted' });
}

/** The link's account, once. */
async function consume(tx: Tx, kind: Kind, value: string): Promise<string> {
  const identifier = key(kind, value);
  const found = await tx.verification.findFirst({ where: { identifier, expiresAt: { gt: new Date() } }, select: { id: true, value: true } });
  if (!found) throw invalidLink();
  const taken = await tx.verification.updateMany({ where: { id: found.id, expiresAt: { gt: new Date() } }, data: { expiresAt: new Date(0) } });
  if (!taken.count) throw invalidLink();
  return found.value;
}

async function setPassword(tx: Tx, userId: string, hash: string): Promise<void> {
  await tx.account.updateMany({ where: { userId, providerId: 'credential' }, data: { password: hash } });
}

@Controller('api/v1/account')
@UseGuards(TokenRateLimitGuard)
export class AccountLinksController {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  @Post('password-reset')
  @HttpCode(202)
  request(@Body() body: unknown) {
    const { email } = parse(z.strictObject({ email: z.string().min(3).max(320) }), body);
    // After the answer, so that its timing says nothing about whether the account exists.
    void this.db.user
      .findUnique({ where: { email: normalizeEmail(email) }, select: { id: true } })
      .then((user) => (user ? issue(this.db, 'password_reset', user) : undefined))
      .catch((error: unknown) => console.error(`A reset link could not be made: ${error instanceof Error ? error.name : 'unknown error'}`));
    return { status: 'accepted' };
  }

  @Post('password-reset/confirm')
  @HttpCode(204)
  async reset(@Body() body: unknown): Promise<void> {
    const input = parse(z.strictObject({ token, password }), body);
    const hash = await hashPassword(input.password);
    await this.db.$transaction(async (tx) => {
      const userId = await consume(tx, 'password_reset', input.token);
      await tx.$queryRaw`SELECT end_account_sessions(${userId}, NULL, 'account.password_reset')::text`;
      await setPassword(tx, userId, hash);
    }, { isolationLevel: 'ReadCommitted' });
  }

  @Post('email-verification/confirm')
  @HttpCode(204)
  async verify(@Body() body: unknown): Promise<void> {
    const input = parse(z.strictObject({ token }), body);
    await this.db.$transaction(async (tx) => {
      const userId = await consume(tx, 'email_verification', input.token);
      await tx.user.update({ where: { id: userId }, data: { emailVerified: true }, select: { id: true } });
    }, { isolationLevel: 'ReadCommitted' });
  }
}

@Controller('api/v1/me')
@UseGuards(SessionGuard)
export class AccountController {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(PasswordAttemptLimiter) private readonly passwords: PasswordAttemptLimiter,
  ) {}

  @Get('account')
  async account(@CurrentActor() actor: Actor) {
    return this.db.user.findUniqueOrThrow({ where: { id: actor.id }, select: { email: true, emailVerified: true } });
  }

  @Post('password')
  @HttpCode(204)
  async change(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<void> {
    const input = parse(z.strictObject({ current: z.string().min(1).max(PASSWORD_MAX), password }), body);
    this.passwords.take(actor.id);
    const hash = await hashPassword(input.password);
    await this.db.$transaction(async (tx) => {
      if (!(await verifyUserPassword(tx, actor.id, input.current))) throw new ApiError(403, 'wrong_password', 'The current password is not correct');
      // Takes the account's lock, so no request of it is in work while its sessions end.
      await tx.$queryRaw`SELECT end_account_sessions(${actor.id}, ${actor.sessionId}, 'account.password_changed')::text`;
      // The session may have been ended while this request waited.
      if (!(await tx.session.count({ where: { id: actor.sessionId, userId: actor.id, expiresAt: { gt: new Date() } } }))) throw new ApiError(401, 'unauthenticated', 'Sign in required');
      await setPassword(tx, actor.id, hash);
    }, { isolationLevel: 'ReadCommitted' });
    this.passwords.clear(actor.id);
  }

  @Post('email-verification')
  @HttpCode(202)
  async verification(@CurrentActor() actor: Actor) {
    await issue(this.db, 'email_verification', actor);
    return { status: 'accepted' };
  }
}
