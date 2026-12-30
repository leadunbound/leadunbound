/** N28: the diagnostic report holds no setting's value and no record. Docker is a stand-in here. */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = resolve('scripts/diagnostics.mjs');

describe('the diagnostic report', () => {
  it('says which settings are set or on, never their values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osp-diag-'));
    writeFileSync(join(dir, 'package.json'), '{"version":"9.9.9"}');
    writeFileSync(join(dir, '.env'), [
      'POSTGRES_PASSWORD=secret-database-password', 'SYSTEM_MAIL_PASSWORD=secret-mail-password', 'SYSTEM_MAIL_USER=person@example.test',
      'SYSTEM_MAIL_ENABLED=true', 'TED_LIVE_ENABLED=nonsense-secret', 'TEST_MAIL_HOST=', '# SUPPRESSION_HASH_KEY=commented-secret', 'APP_URL=https://private.example.test',
    ].join('\n'));
    writeFileSync(join(dir, 'docker'), '#!/bin/sh\ncase "$*" in\n  "compose ps"*) echo "api|running|healthy|0" ;;\n  "compose exec"*) echo "queued|2" ;;\n  *) echo "1.2.3" ;;\nesac\n');
    chmodSync(join(dir, 'docker'), 0o755);

    const text = execFileSync(process.execPath, [script], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    const report = JSON.parse(text);
    expect(text).not.toMatch(/secret|person@|private\.example/);
    expect(report.settings).toEqual({ POSTGRES_PASSWORD: 'set', SYSTEM_MAIL_PASSWORD: 'set', SYSTEM_MAIL_USER: 'set', SYSTEM_MAIL_ENABLED: 'on', TED_LIVE_ENABLED: 'off', TEST_MAIL_HOST: 'empty', APP_URL: 'set' });
    expect(report).toMatchObject({ version: '9.9.9', services: [{ service: 'api', state: 'running', health: 'healthy', exit: 0 }], jobs: [{ state: 'queued', count: 2 }] });
  });
});
