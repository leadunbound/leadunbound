import { afterEach, describe, expect, it, vi } from 'vitest';

// Both are replaced, so nothing here can reach TED: only what the fetch is allowed to do is observed.
const { ingest, safeFetch } = vi.hoisted(() => ({ ingest: vi.fn(), safeFetch: vi.fn() }));
vi.mock('../../apps/worker/src/ingest.js', () => ({ ingest, IngestFailure: Error }));
vi.mock('../../apps/worker/src/safe-fetch.js', () => ({ safeFetch }));
const { fetchTed } = await import('../../apps/worker/src/ted-fetch.js');

const input = { sourceId: '00000000-0000-4000-8000-000000000001', query: 'synthetic', page: 1 };
const allowed = async (live: boolean | undefined) => {
  await fetchTed({} as never, 'workspace', 'job', input, null, { live });
  return ingest.mock.lastCall![1].allowed as boolean;
};

describe('the worker and the server setting', () => {
  afterEach(() => vi.clearAllMocks());

  it('allows a real TED request only when the setting is on', async () => {
    expect(await allowed(undefined)).toBe(false);
    expect(await allowed(false)).toBe(false);
    expect(await allowed(true)).toBe(true);
    expect(safeFetch).not.toHaveBeenCalled();
  });
});
