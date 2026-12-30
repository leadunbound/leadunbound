import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as brand from '../../apps/web/src/lib/brand.js';

const read = (path: string) => readFileSync(path, 'utf8');
const sources = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx|mjs|css|svg)$/.test(f) && !f.includes('node_modules')).map((f) => join(dir, f));

describe('product name (owner, 2026-12-30)', () => {
  it('is written one way', () => {
    expect([brand.PRODUCT_NAME, brand.PRODUCT_ID, brand.TAGLINE, brand.SECONDARY_TAGLINE]).toEqual(
      ['LeadUnbound', 'leadunbound', 'Own your pipeline.', 'Your agents. Your AI. Your data.']);
  });

  it('replaces the previous name everywhere a person currently reads it', () => {
    const current = [
      ...['apps/web/src', 'apps/api/src', 'apps/worker/src', 'apps/local-agent-runner/src', 'packages/auth/src', 'packages/shared/src', 'scripts'].flatMap(sources),
      'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md', 'ROADMAP.md', '.env.example',
      ...readdirSync('docs').filter((f) => f.endsWith('.md') && f !== 'BRANDING.md').map((f) => join('docs', f)),
    ];
    expect(current.filter((file) => /open sales platform/i.test(read(file)))).toEqual([]);
    expect(current.filter((file) => /LeadUnBound|Leadunbound|Lead Unbound/.test(read(file)))).toEqual([]);
  });

  it('describes its maturity one way', () => {
    const pages = sources('apps/web/src');
    expect(pages.filter((file) => /beta candidate|public beta|\bbeta\b/i.test(read(file)))).toEqual([]);
    expect(read('apps/web/src/app/self-host/page.tsx')).toContain('This is an experimental alpha.');
  });

  it('is the only product name sent to other servers', () => {
    const sent = ['apps/api/src', 'apps/worker/src', 'apps/local-agent-runner/src', 'packages'].flatMap(sources).filter((file) => !file.includes('/dist/'));
    expect(sent.filter((file) => /OpenSalesPlatform/.test(read(file)))).toEqual([]);
  });

  it('names the API description and the authentication library', () => {
    expect(read('apps/api/src/openapi.ts')).toContain("title: 'LeadUnbound API'");
    expect(read('packages/auth/src/index.ts')).toContain("appName: 'LeadUnbound'");
  });

  it('draws the logo files from the same shapes as the application', () => {
    for (const theme of ['light', 'dark']) {
      const mark = read(`docs/brand/leadunbound-mark-${theme}.svg`);
      const wordmark = read(`docs/brand/leadunbound-wordmark-${theme}.svg`);
      for (const d of [brand.MARK_RING, brand.MARK_ARROW]) expect(mark).toContain(d);
      for (const d of [brand.WORDMARK_LEAD, brand.WORDMARK_UNBOUND]) expect(wordmark).toContain(d);
    }
    const favicon = read('apps/web/src/app/icon.svg');
    expect(favicon).toContain(brand.MARK_RING);
    expect(favicon).toContain('prefers-color-scheme: dark');
  });
});

// Renaming these would orphan data, end webhook integrations or change how other servers see us.
describe('identifiers kept for compatibility', () => {
  it.each([
    ['compose.yaml', 'name: open-sales-platform\n'],
    ['compose.yaml', '${OSP_IMAGE:-open-sales-platform:local}'],
    ['compose.yaml', 'POSTGRES_DB: osp\n'],
    ['package.json', '"name": "open-sales-platform"'],
    ['apps/worker/src/webhook-send.ts', "'x-osp-signature'"],
    ['apps/worker/src/robots.ts', "'opensalesplatform'"],
    ['packages/shared/src/suppression.ts', "'osp-suppression-key-id'"],
    ['apps/api/src/webhook-signature.ts', "'osp-webhook-secret-v1'"],
  ])('%s keeps %s', (file, text) => {
    expect(read(file)).toContain(text);
  });
});
