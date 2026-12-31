/** G10: the database administrator credential reaches the role-creating step only, and as a file. */
import { readFileSync } from 'node:fs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adminUrl } from '@osp/database/provision';

const compose = readFileSync('compose.yaml', 'utf8');
/** The text of one entry under `services:`. */
const service = (name: string) => new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n|  #.*\\n)*)`).exec(compose)?.[1] ?? '';

describe('live source switches', () => {
  it.each(['TED_LIVE_ENABLED', 'ENRICHMENT_LIVE_ENABLED'])('gives %s to both the API and the worker, off by default', (name) => {
    expect(compose.split(`${name}: \${${name}:-false}`)).toHaveLength(3);
  });
});

describe('administrator credential', () => {
  it('is in no environment except the database server’s own', () => {
    for (const name of ['provision', 'migrate', 'api', 'worker', 'web', 'edge', 'valkey']) {
      expect(service(name), name).not.toBe('');
      expect(service(name), name).not.toContain('POSTGRES_PASSWORD');
    }
    expect(service('provision')).toContain('ADMIN_DATABASE_PASSWORD_FILE: /run/secrets/postgres_admin');
  });

  it('is not given to the step that runs Prisma, which gets the migration role only', () => {
    expect(service('migrate')).toContain('exec node_modules/.bin/prisma migrate deploy');
    expect(service('migrate')).not.toMatch(/ADMIN_|postgres_admin|secrets:/);
    expect(service('provision')).not.toContain('prisma');
  });
});

describe('the administrator URL', () => {
  it('takes its password from the named file, whatever characters it has', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'osp-admin-')), 'password');
    writeFileSync(file, 'p@ss/w:rd#1\n');
    const url = new URL(adminUrl({ ADMIN_DATABASE_URL: 'postgresql://postgres@postgres:5432/osp', ADMIN_DATABASE_PASSWORD_FILE: file }));
    expect(decodeURIComponent(url.password)).toBe('p@ss/w:rd#1');
    expect(url.username).toBe('postgres');
    expect(adminUrl({ ADMIN_DATABASE_URL: 'postgresql://postgres:x@h/osp' })).toBe('postgresql://postgres:x@h/osp');
  });
});
