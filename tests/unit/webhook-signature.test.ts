/** SF-16: derivation of webhook secrets and verification of signatures. Synthetic values only. */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signatureMatches, webhookSecret, webhookSignature } from '../../apps/api/src/webhook-signature.js';

const KEY = 'test-only-webhook-key-00000000000000';
const [W, S] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

describe('webhook secrets', () => {
  it('differ with the key, the workspace, the source and the version, and are stable otherwise', () => {
    const base = webhookSecret(KEY, W, S, 1);
    expect(webhookSecret(KEY, W, S, 1)).toBe(base);
    expect(base).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const others = [webhookSecret(`${KEY}x`, W, S, 1), webhookSecret(KEY, S, S, 1), webhookSecret(KEY, W, W, 1), webhookSecret(KEY, W, S, 2)];
    expect(new Set([base, ...others]).size).toBe(5);
  });
});

describe('webhook signatures', () => {
  const body = Buffer.from('{"a": 1}');
  const given = webhookSignature('secret', '1700000000', 'evt-1', body);

  it('are HMAC-SHA-256 over the timestamp, event id and body exactly as sent', () => {
    expect(given).toBe(`v1=${createHmac('sha256', 'secret').update('1700000000.evt-1.{"a": 1}').digest('hex')}`);
    expect(signatureMatches('secret', '1700000000', 'evt-1', body, given)).toBe(true);
  });

  it('do not match when anything differs', () => {
    expect(signatureMatches('other', '1700000000', 'evt-1', body, given)).toBe(false);
    expect(signatureMatches('secret', '1700000001', 'evt-1', body, given)).toBe(false);
    expect(signatureMatches('secret', '1700000000', 'evt-2', body, given)).toBe(false);
    expect(signatureMatches('secret', '1700000000', 'evt-1', Buffer.from('{"a":1}'), given)).toBe(false);
    for (const wrong of ['', 'v1=', given.slice(0, -1), `${given}0`, given.toUpperCase(), given.slice(3)]) {
      expect(signatureMatches('secret', '1700000000', 'evt-1', body, wrong)).toBe(false);
    }
  });
});
