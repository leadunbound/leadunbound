/** SF-14: the request-size configuration of the edge proxy and the API agree with the approved file limit. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CSV_LIMITS } from '../../packages/shared/src/csv.js';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const caddy = read('infrastructure/caddy/routes');
const MB = 1_000_000;
const limit = (matcher: string) => {
  const found = new RegExp(`request_body @${matcher} \\{\\s*max_size (\\d+)MB\\s*\\}`).exec(caddy);
  return found ? Number(found[1]) * MB : undefined;
};

describe('request size limits', () => {
  it('keeps the application file limit at 5 MiB', () => {
    expect(CSV_LIMITS.bytes).toBe(5 * 1024 * 1024);
  });

  it('allows the large body at the edge on the import path only', () => {
    const path = /@csv path_regexp (\S+)/.exec(caddy)![1]!;
    expect(caddy).toContain(`@rest not path_regexp ${path}`);
    const matches = (value: string) => new RegExp(path).test(value);
    expect(matches('/api/v1/workspaces/0b0b/contacts/import')).toBe(true);
    for (const other of ['/api/v1/workspaces/0b0b/contacts', '/api/v1/workspaces/0b0b/contacts/import/x', '/api/v1/workspaces/a/b/contacts/import', '/contacts/import']) {
      expect(matches(other), other).toBe(false);
    }
    expect([limit('csv'), limit('rest')]).toEqual([8 * MB, MB]);
    // No unmatched limit that would apply to everything.
    expect(caddy).not.toMatch(/request_body \{/);
  });

  it('serves the same routes and limits over HTTP and HTTPS (G1)', () => {
    for (const file of ['infrastructure/caddy/Caddyfile', 'infrastructure/caddy/Caddyfile.https']) {
      expect(read(file), file).toContain('import routes');
      expect(read(file), file).toContain('import app');
      expect(read(file), file).not.toContain('request_body');
    }
  });

  it('leaves room in both for a file at the limit, encoded', () => {
    const encoded = Math.ceil(CSV_LIMITS.bytes / 3) * 4;
    const api = Number(/IMPORT_BODY_LIMIT = '(\d+)mb'/.exec(read('apps/api/src/csv-service.ts'))![1]) * 1024 * 1024;
    // Room for the mapping and the other fields.
    expect(Math.min(limit('csv')!, api) - encoded).toBeGreaterThan(64 * 1024);
    expect(read('apps/api/src/app.ts')).toContain("useBodyParser('json', { limit: '64kb' })");
  });
});
