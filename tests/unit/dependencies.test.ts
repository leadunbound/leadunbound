import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const lockfile = readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8');
const resolved = (name: string) =>
  [...lockfile.matchAll(new RegExp(`^  ${name}@(\\d+)\\.(\\d+)\\.(\\d+)`, 'gm'))].map((m) => m.slice(1).map(Number));
const atLeast = (version: number[], minimum: number[]) => {
  const index = version.findIndex((part, i) => part !== minimum[i]);
  return index === -1 || version[index]! > minimum[index]!;
};

describe('patched transitive dependencies', () => {
  it.each([
    ['effect', [3, 22, 1], 'GHSA-7589-6fvf-x4pw'],
    ['mysql2', [3, 25, 0], 'GHSA-f763-mv98-7rv9'],
  ])('resolves %s only at or above %j (%s)', (name, minimum) => {
    const versions = resolved(name);
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) expect(atLeast(version, minimum), version.join('.')).toBe(true);
  });
});

describe('production dependency exclusions', () => {
  it('never installs elkjs', () => {
    expect(resolved('elkjs')).toEqual([]);
  });

  it('keeps the Prisma CLI out of production dependencies', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../packages/database/package.json', import.meta.url), 'utf8')) as Record<string, Record<string, string>>;
    expect(manifest.dependencies).not.toHaveProperty('prisma');
    expect(manifest.devDependencies).toHaveProperty('prisma');
    expect(lockfile).not.toMatch(/^ {6}prisma: /m);
  });
});

describe('runtime image contents', () => {
  it('copies the web public directory once one exists', () => {
    const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    expect(!existsSync(new URL('../../apps/web/public', import.meta.url)) || dockerfile.includes('/app/apps/web/public')).toBe(true);
  });
});
