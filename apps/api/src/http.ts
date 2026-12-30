import {
  Catch,
  HttpException,
  Inject,
  Injectable,
  createParamDecorator,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
} from '@nestjs/common';
import { isIPv6 } from 'node:net';
import type { Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import { CLIENT_IP_HEADER, type Auth } from '@osp/auth';
import { isBusy, NotAMemberError } from '@osp/database';
import { can, type Permission, type Role } from '@osp/shared';
import type { ApiConfig } from './config.js';

export const DB = Symbol('db');
export const AUTH = Symbol('auth');
export const CONFIG = Symbol('config');

export interface Actor {
  id: string;
  sessionId: string;
  email: string;
  name: string;
}
type AuthedRequest = Request & { actor?: Actor };

export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
  ) {
    super({ error: { code, message } }, status);
  }
}

export const notFound = () => new ApiError(404, 'not_found', 'Not found');

export function requirePermission(role: Role, permission: Permission): void {
  if (!can(role, permission)) throw new ApiError(403, 'forbidden', 'Your role does not allow this action');
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.') || 'body');
    throw new ApiError(422, 'validation_failed', `Invalid fields: ${[...new Set(fields)].join(', ')}`);
  }
  return result.data;
}

/** A malformed identifier is indistinguishable from one that is not visible. */
export function uuid(value: string): string {
  if (!z.uuid().safeParse(value).success) throw notFound();
  return value.toLowerCase();
}

/**
 * G12: how much of the pool one account may hold. Its further requests wait their turn, so that they hold no
 * connection, and another account is not kept waiting behind them.
 */
export class AccountGate {
  private readonly accounts = new Map<string, { running: number; waiting: Array<() => void> }>();

  constructor(private readonly running = 4, private readonly queued = 40, private readonly waitMs = 10_000) {}

  async enter(account: string): Promise<() => void> {
    const state = this.accounts.get(account) ?? { running: 0, waiting: [] };
    this.accounts.set(account, state);
    if (state.running < this.running) state.running++;
    else {
      if (state.waiting.length >= this.queued) throw new ApiError(429, 'rate_limited', 'Too many requests at once; try again shortly');
      await new Promise<void>((turn, refuse) => {
        const waiting = () => {
          clearTimeout(timer);
          turn();
        };
        const timer = setTimeout(() => {
          state.waiting.splice(state.waiting.indexOf(waiting), 1);
          refuse(new ApiError(503, 'busy', 'The server is busy; try again shortly'));
        }, this.waitMs);
        state.waiting.push(waiting);
      });
    }
    let left = false;
    return () => {
      if (left) return;
      left = true;
      // The place passes to whoever waits longest.
      const next = state.waiting.shift();
      if (next) return next();
      if (--state.running === 0) this.accounts.delete(account);
    };
  }
}

const gate = new AccountGate();

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) throw new ApiError(401, 'unauthenticated', 'Sign in required');
    const response = context.switchToHttp().getResponse<Response>();
    const leave = await gate.enter(session.user.id);
    if (response.destroyed || response.writableEnded) leave();
    else response.once('close', leave);
    request.actor = {
      id: session.user.id,
      sessionId: session.session.id,
      email: session.user.email,
      name: session.user.name,
    };
    return true;
  }
}

export const CurrentActor = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  return context.switchToHttp().getRequest<AuthedRequest>().actor;
});

/** CSRF defence: state-changing requests must come from the application's own origin. */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: ApiConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
    if (request.headers.origin !== this.config.appUrl) {
      throw new ApiError(403, 'bad_origin', 'Request origin is not allowed');
    }
    return true;
  }
}

/** Per-process, per-client fixed window for the unauthenticated token endpoints. */
function ipv6Prefix(address: string): string {
  const [head = '', tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** A per-process, per-client window of one minute. */
export class ClientRateWindow {
  private readonly hits = new Map<string, { count: number; reset: number }>();

  constructor(private readonly limit: number) {}

  take(request: Request): void {
    const address = String(request.headers[CLIENT_IP_HEADER] ?? '') || 'unknown';
    // One IPv6 customer usually holds a whole /64.
    const key = isIPv6(address) ? ipv6Prefix(address) : address;
    const now = Date.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    }
    let entry = this.hits.get(key);
    if (!entry || entry.reset < now) {
      entry = { count: 0, reset: now + 60_000 };
      this.hits.set(key, entry);
    }
    if (++entry.count > this.limit) throw new ApiError(429, 'rate_limited', 'Too many attempts; try again shortly');
  }
}

@Injectable()
export class TokenRateLimitGuard implements CanActivate {
  private readonly window = new ClientRateWindow(20);

  constructor(@Inject(CONFIG) private readonly config: ApiConfig) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.config.authRateLimit === false) return true;
    this.window.take(context.switchToHttp().getRequest<Request>());
    return true;
  }
}

@Injectable()
export class PasswordAttemptLimiter {
  private readonly attempts = new Map<string, { count: number; reset: number }>();

  take(userId: string): void {
    const now = Date.now();
    if (this.attempts.size > 10_000) {
      for (const [k, v] of this.attempts) if (v.reset < now) this.attempts.delete(k);
    }
    let entry = this.attempts.get(userId);
    if (!entry || entry.reset < now) {
      entry = { count: 0, reset: now + 60_000 };
      this.attempts.set(userId, entry);
    }
    if (++entry.count > 5) throw new ApiError(429, 'rate_limited', 'Too many attempts; try again shortly');
  }

  clear(userId: string): void {
    this.attempts.delete(userId);
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof ApiError) {
      response.status(error.getStatus()).json(error.getResponse());
    } else if (error instanceof NotAMemberError) {
      response.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
    } else if (error instanceof HttpException) {
      const status = error.getStatus();
      response.status(status).json({ error: { code: status === 404 ? 'not_found' : 'request_error', message: 'Request failed' } });
    } else if (isBusy(error)) {
      response.status(503).set('Retry-After', '2').json({ error: { code: 'busy', message: 'The server is busy; try again shortly' } });
    } else {
      // Log the class only: messages from the database driver can contain row data.
      console.error('Unhandled error:', error instanceof Error ? error.name : typeof error);
      response.status(500).json({ error: { code: 'internal', message: 'Internal error' } });
    }
  }
}
