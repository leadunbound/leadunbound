/** DEMO synthetic: the operator's campaign mailbox. Nothing here reaches a network. */
import { campaignMailConfig, secureServer } from '@osp/worker';
import { describe, expect, it } from 'vitest';
import { authenticatedBy } from '../../apps/worker/src/mail.js';

const env = {
  CAMPAIGN_MAIL_ENABLED: 'true', CAMPAIGN_SMTP_HOST: 'mail.test', CAMPAIGN_IMAP_HOST: 'mail.test',
  CAMPAIGN_MAIL_USER: 'demo', CAMPAIGN_MAIL_PASSWORD: 'test-only', CAMPAIGN_MAIL_FROM: 'demo@example.test',
};

describe('the configuration', () => {
  it('is off unless switched on exactly, and then does not reach outside without its own switch', () => {
    expect(campaignMailConfig({})).toBeUndefined();
    expect(campaignMailConfig({ ...env, CAMPAIGN_MAIL_ENABLED: 'yes' })).toBeUndefined();
    expect(campaignMailConfig(env)).toMatchObject({ external: false, smtp: { port: 587, tls: 'starttls' }, imap: { port: 993, tls: 'implicit' } });
    expect(campaignMailConfig({ ...env, MAILBOX_EXTERNAL_ENABLED: 'true' })).toMatchObject({ external: true });
  });

  it.each(['CAMPAIGN_SMTP_HOST', 'CAMPAIGN_IMAP_HOST', 'CAMPAIGN_MAIL_USER', 'CAMPAIGN_MAIL_PASSWORD', 'CAMPAIGN_MAIL_FROM'])('refuses to start without %s', (name) => {
    expect(() => campaignMailConfig({ ...env, [name]: '' })).toThrow(name);
  });

  it('knows no unencrypted mode', () => {
    expect(() => campaignMailConfig({ ...env, CAMPAIGN_SMTP_TLS: 'none' })).toThrow('CAMPAIGN_SMTP_TLS');
    expect(() => campaignMailConfig({ ...env, CAMPAIGN_IMAP_TLS: 'none' })).toThrow('CAMPAIGN_IMAP_TLS');
  });
});

it.each([
  ['a public address while external connections are off', false, '93.184.216.34'],
  ['a metadata address even when they are on', true, '169.254.169.254'],
])('refuses %s', async (_, external, address) => {
  const config = campaignMailConfig({ ...env, MAILBOX_EXTERNAL_ENABLED: String(external) })!;
  const server = secureServer(config, async () => [{ address, family: 4 }]);
  await expect(server.fetch(null)).rejects.toThrow('address');
  await expect(Promise.resolve(server.send({ from: 'a@example.test', to: 'b@example.test', subject: 's', body: 'b', headers: {}, idempotencyKey: 'k' }))).rejects.toThrow('address');
});

describe('who a message is from, as the receiving server reports it (R-46)', () => {
  const from = 'buyer@example.test';
  const check = (header: string) => authenticatedBy(header, 'mx.operator.test', from);
  const pass = 'Authentication-Results: mx.operator.test;\r\n spf=pass smtp.mailfrom=example.test;\r\n dmarc=pass (p=reject) header.from=example.test\r\n';

  it('is believed only from the operator’s own server, for the address’s own domain', () => {
    expect(check(pass)).toBe(true);
    expect(authenticatedBy(pass, undefined, from)).toBe(false);
    expect(check(pass.replace('mx.operator.test', 'mx.attacker.test'))).toBe(false);
    expect(check(pass.replace('header.from=example.test', 'header.from=attacker.test'))).toBe(false);
    expect(check(pass.replace('dmarc=pass', 'dmarc=fail'))).toBe(false);
  });

  it('reads only the topmost header, which the receiving server wrote', () => {
    expect(check(`Authentication-Results: mx.operator.test; dmarc=fail header.from=example.test\r\n${pass}`)).toBe(false);
    expect(check(`Authentication-Results: elsewhere.test; none\r\n${pass}`)).toBe(false);
  });

  it('is not misled by a comment or a quoted value', () => {
    expect(check('Authentication-Results: mx.operator.test; spf=fail (x; dmarc=pass header.from=example.test)\r\n')).toBe(false);
    expect(check('Authentication-Results: mx.operator.test; spf=fail smtp.mailfrom="a; dmarc=pass header.from=example.test"\r\n')).toBe(false);
  });
});
