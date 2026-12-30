import http from 'node:http';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTransport, parseEndpoints, resolveDestination } from '../../packages/ai-gateway/src/index.js';

const endpoints = parseEndpoints(JSON.stringify({ endpoints: { local: { kind: 'openai_compatible', url: 'http://127.0.0.1:9/v1', location: 'local' } } }));

afterEach(() => vi.restoreAllMocks());

describe('an error while handling response headers (R-37)', () => {
  it('fails the request instead of stopping the process', async () => {
    vi.spyOn(http, 'request').mockImplementation(((_options: unknown, onResponse: (response: unknown) => void) => {
      const outgoing = Object.assign(new EventEmitter(), {
        setHeader: () => {},
        end: () => queueMicrotask(() => onResponse({ statusCode: 200, get headers(): never { throw new Error('broken'); }, destroy: () => {} })),
      });
      return outgoing;
    }) as unknown as typeof http.request);
    const transport = createTransport({ destination: resolveDestination('openai_compatible', 'local', endpoints), localOnly: true });
    await expect(transport.send({ method: 'GET', path: '/models' })).rejects.toMatchObject({ code: 'invalid_response' });
  });
});
