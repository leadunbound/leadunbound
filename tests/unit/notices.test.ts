/** G6: an image carries the licence texts of what it ships. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

function root(files: Record<string, string>) {
  const at = mkdtempSync(join(tmpdir(), 'osp-notices-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), text);
  }
  return at;
}
const store = (name: string, version = '1.0.0') => `node_modules/.pnpm/${name.replace('/', '+')}@${version}/node_modules/${name}`;

describe('third-party notices', () => {
  it('gives every package its licence name and texts, and names those that ship none', () => {
    const at = root({
      [`${store('with-text')}/package.json`]: '{"name":"with-text","version":"1.0.0","license":"MIT","repository":{"url":"git+https://example.test/with-text.git"}}',
      [`${store('with-text')}/LICENSE`]: 'Copyright DEMO with-text',
      [`${store('with-text')}/NOTICE.md`]: 'DEMO notice',
      [`${store('@scope/bare', '2.0.0')}/package.json`]: '{"name":"@scope/bare","version":"2.0.0","license":"LGPL-3.0-or-later"}',
    });
    const out = execFileSync('node', ['scripts/third-party-notices.mjs', at], { encoding: 'utf8' });
    expect(out).toContain('with-text@1.0.0 (MIT)\nSource: git+https://example.test/with-text.git');
    expect(out).toContain('Copyright DEMO with-text');
    expect(out).toContain('DEMO notice');
    expect(out).toContain('@scope/bare@2.0.0 (LGPL-3.0-or-later)\nSource: https://www.npmjs.com/package/@scope/bare/v/2.0.0\nThe package ships no licence file.');
    expect(out.indexOf('@scope/bare@')).toBeLessThan(out.indexOf('with-text@'));
  });
});
