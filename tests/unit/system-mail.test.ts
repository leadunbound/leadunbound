/** Transactional system mail through the operator's SMTP server. Off unless switched on, and only ever over TLS. */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { systemMailConfig, systemSmtp } from '@osp/worker';
import { certificate, smtpServer } from '../fixtures/smtp.js';

let tls: ReturnType<typeof certificate>;
let ca: string;
let server: Awaited<ReturnType<typeof smtpServer>> | undefined;
beforeAll(() => {
  tls = certificate();
  ca = join(mkdtempSync(join(tmpdir(), 'osp-ca-')), 'ca.pem');
  writeFileSync(ca, tls.cert);
});
afterEach(async () => { await server?.close(); server = undefined; });

const env = (over: Record<string, string> = {}) => ({
  SYSTEM_MAIL_ENABLED: 'true', SYSTEM_MAIL_HOST: 'localhost', SYSTEM_MAIL_PORT: '2525', SYSTEM_MAIL_FROM: 'no-reply@example.test',
  SYSTEM_MAIL_USER: 'mailer', SYSTEM_MAIL_PASSWORD: 'synthetic-password', APP_URL: 'https://osp.example.test', ...over,
});
const MESSAGE = { to: 'person@example.test', subject: 'Reset your password', body: 'Open https://osp.example.test/x', id: '11111111-1111-4111-8111-111111111111' };
const send = async (mode: 'starttls' | 'implicit' | 'plain', over: Record<string, string> = {}) => {
  server = await smtpServer(tls, mode);
  const config = systemMailConfig(env({ SYSTEM_MAIL_PORT: String(server.port), SYSTEM_MAIL_CA_FILE: ca, SYSTEM_MAIL_TLS: mode === 'implicit' ? 'implicit' : 'starttls', ...over }))!;
  return systemSmtp(config)(MESSAGE);
};

describe('configuration', () => {
  it('is off unless SYSTEM_MAIL_ENABLED is exactly true, whatever else is set', () => {
    for (const value of ['', 'false', 'TRUE', '1', 'yes']) expect(systemMailConfig(env({ SYSTEM_MAIL_ENABLED: value })), value).toBeUndefined();
    expect(systemMailConfig({})).toBeUndefined();
  });

  it('refuses to start half configured', () => {
    for (const missing of ['SYSTEM_MAIL_HOST', 'SYSTEM_MAIL_FROM', 'SYSTEM_MAIL_USER', 'SYSTEM_MAIL_PASSWORD', 'APP_URL']) {
      expect(() => systemMailConfig(env({ [missing]: '' })), missing).toThrow(missing);
    }
    expect(() => systemMailConfig(env({ APP_URL: 'http://osp.example.test' }))).toThrow('https');
    expect(() => systemMailConfig(env({ SYSTEM_MAIL_FROM: 'a@example.test\r\nBcc: b@example.test' }))).toThrow('SYSTEM_MAIL_FROM');
    expect(() => systemMailConfig(env({ SYSTEM_MAIL_TLS: 'none' }))).toThrow('SYSTEM_MAIL_TLS');
    expect(() => systemMailConfig(env({ SYSTEM_MAIL_PORT: '0' }))).toThrow('SYSTEM_MAIL_PORT');
  });

  it('takes port 465 as TLS from the first byte and every other port as STARTTLS', () => {
    expect(systemMailConfig(env({ SYSTEM_MAIL_PORT: '465' }))?.tls).toBe('implicit');
    expect(systemMailConfig(env({ SYSTEM_MAIL_PORT: '587' }))?.tls).toBe('starttls');
    expect(systemMailConfig(env({ SYSTEM_MAIL_PORT: '' }))).toMatchObject({ port: 587, tls: 'starttls' });
  });

  it('is off by default in the deployment, and only the worker gets the settings', () => {
    const compose = readFileSync('compose.yaml', 'utf8');
    const service = (name: string) => new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n|  #.*\\n)*)`).exec(compose)?.[1] ?? '';
    expect(service('worker')).toContain('SYSTEM_MAIL_ENABLED: ${SYSTEM_MAIL_ENABLED:-false}');
    for (const name of ['api', 'web', 'edge', 'migrate', 'provision']) expect(service(name), name).not.toContain('SYSTEM_MAIL');
    expect(readFileSync('.env.example', 'utf8')).not.toMatch(/^SYSTEM_MAIL/m);
  });
});

describe('sending', () => {
  it('upgrades to TLS before it authenticates or sends', async () => {
    expect(await send('starttls')).toBe('accepted');
    expect(server!.received).toMatchObject([{ from: 'no-reply@example.test', to: ['person@example.test'], secure: true }]);
    expect(server!.received[0]!.data).toContain('Subject: Reset your password');
    expect(server!.commands.filter((one) => !one.secure).map((one) => one.line.split(' ')[0])).toEqual(['EHLO', 'STARTTLS']);
  });

  it('sends over implicit TLS', async () => {
    expect(await send('implicit')).toBe('accepted');
    expect(server!.received).toHaveLength(1);
  });

  it('sends nothing, not even the password, to a server without TLS', async () => {
    expect(await send('plain')).not.toBe('accepted');
    expect(server!.received).toEqual([]);
    expect(server!.commands.some((one) => /^(AUTH|MAIL|RCPT|DATA)/i.test(one.line))).toBe(false);
  });

  it('sends nothing to a server whose certificate does not verify', async () => {
    for (const mode of ['starttls', 'implicit'] as const) {
      await server?.close();
      expect(await send(mode, { SYSTEM_MAIL_CA_FILE: '' })).not.toBe('accepted');
      expect(server!.received).toEqual([]);
      expect(server!.commands.some((one) => /^AUTH/i.test(one.line))).toBe(false);
    }
  });
});
