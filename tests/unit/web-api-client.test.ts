import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../../apps/web/src/lib/api.js';

function mockFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('web api client', () => {
  it('resolves to the parsed JSON body on success', async () => {
    const fetchMock = mockFetch(jsonResponse({ id: 'abc', ok: true }, 200));
    await expect(api('GET', '/api/things')).resolves.toEqual({ id: 'abc', ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/things');
  });

  it('rejects with an ApiError carrying the status, code and message of a JSON failure', async () => {
    mockFetch(jsonResponse({ error: { code: 'not_found', message: 'Thing missing' } }, 404));
    const error = await api('GET', '/api/things/1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'Thing missing' });
  });

  it('rejects with request_failed when the failure has no JSON body', async () => {
    mockFetch(new Response('Bad Gateway', { status: 502 }));
    const error = await api('GET', '/api/things').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: 'request_failed' });
  });

  it('sends no content-type header when there is no body', async () => {
    const fetchMock = mockFetch(jsonResponse({}, 200));
    await api('GET', '/api/things');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has('content-type')).toBe(false);
    expect(init.body).toBeUndefined();
  });
});
