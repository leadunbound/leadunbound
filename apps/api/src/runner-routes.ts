/**
 * The routes a runner calls. They are mounted by themselves, outside the session and same-origin rules: a pairing code
 * or a runner token takes their place. Bodies are small, never decompressed and never logged.
 */
import { isBusy } from '@osp/database';
import express, { type Request, type Response } from 'express';
import { CLIENT_IP_HEADER } from '@osp/auth';
import { RUNNER_LIMITS, RUNNER_PROTOCOL, RUNNER_PROTOCOL_HEADER } from '@osp/shared';
import { ApiError } from './http.js';
import { sha256, type RunnerService } from './runner-service.js';

const PER_TOKEN_PER_MINUTE = 120;
const WRONG_CODES_PER_MINUTE = 5;

/** Counts per key and minute; `take` refuses once the limit is reached. */
function counter(limit: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  const entry = (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    let found = hits.get(key);
    if (!found || found.reset < now) hits.set(key, (found = { count: 0, reset: now + 60_000 }));
    return found;
  };
  const refuse = () => new ApiError(429, 'rate_limited', 'Too many requests; try again shortly');
  return {
    check: (key: string) => {
      if (entry(key).count >= limit) throw refuse();
    },
    add: (key: string) => void entry(key).count++,
    take: (key: string) => {
      if (++entry(key).count > limit) throw refuse();
    },
  };
}

export function mountRunnerRoutes(server: express.Express, runners: RunnerService): void {
  const wrongCodes = counter(WRONG_CODES_PER_MINUTE);
  const perToken = counter(PER_TOKEN_PER_MINUTE);

  const route = (path: string, limit: number, handle: (request: Request, body: unknown, response: Response) => Promise<unknown>) => {
    const raw = express.raw({ type: () => true, limit, inflate: false });
    const fail = (response: Response, error: unknown) => {
      if (error instanceof ApiError) return void response.status(error.getStatus()).json(error.getResponse());
      console.error(`Runner route failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      if (isBusy(error)) return void response.status(503).set('Retry-After', '2').json({ error: { code: 'busy', message: 'The server is busy; try again shortly' } });
      response.status(500).json({ error: { code: 'internal', message: 'Internal error' } });
    };
    server.post(path, (request, response) => {
      if (request.headers[RUNNER_PROTOCOL_HEADER] !== String(RUNNER_PROTOCOL)) {
        return fail(response, new ApiError(426, 'runner_upgrade_required', 'This runner protocol version is not supported'));
      }
      raw(request, response, (failed?: unknown) => {
        if (failed) return void response.status((failed as { status?: number }).status ?? 400).json({ error: { code: 'request_error', message: 'Request failed' } });
        let body: unknown = {};
        try {
          if (Buffer.isBuffer(request.body) && request.body.length) body = JSON.parse(request.body.toString('utf8'));
        } catch {
          return fail(response, new ApiError(400, 'request_error', 'Request failed'));
        }
        handle(request, body, response).then(
          (answer) => void (answer === null ? response.status(204).end() : response.status(200).json(answer)),
          (error: unknown) => fail(response, error),
        );
      });
    });
  };

  const authenticated = (handle: (runner: string, request: Request, body: unknown, response: Response, token: string) => Promise<unknown>) =>
    async (request: Request, body: unknown, response: Response) => {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
      if (!token) throw new ApiError(401, 'unauthorized', 'This runner token is not accepted');
      perToken.take(sha256(token));
      return handle(await runners.authenticate(token), request, body, response, token);
    };
  const job = (request: Request) => (request.params as { jobId: string }).jobId;

  route('/api/v1/runners/pair', RUNNER_LIMITS.pairBytes, async (request, body) => {
    const address = String(request.headers[CLIENT_IP_HEADER] ?? '') || 'unknown';
    wrongCodes.check(address);
    try {
      return await runners.pair(body);
    } catch (error) {
      if (error instanceof ApiError) wrongCodes.add(address);
      throw error;
    }
  });
  route('/api/v1/runners/lease', RUNNER_LIMITS.leaseBytes, authenticated((runner, _request, body, response) => runners.lease(runner, body, () => response.destroyed)));
  route('/api/v1/runners/jobs/:jobId/heartbeat', RUNNER_LIMITS.heartbeatBytes, authenticated((runner, request, body) => runners.heartbeat(runner, job(request), body)));
  route('/api/v1/runners/jobs/:jobId/result', RUNNER_LIMITS.jobBytes, authenticated((runner, request, body) => runners.result(runner, job(request), body)));
  route('/api/v1/runners/token', RUNNER_LIMITS.heartbeatBytes, authenticated((runner, _request, _body, _response, token) => runners.rotate(runner, token)));
}
