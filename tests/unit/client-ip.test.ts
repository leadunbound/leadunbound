import { describe, expect, it } from 'vitest';
import { createClientIpResolver } from '@osp/api/client-ip';

const resolve = createClientIpResolver(['172.31.250.2', 'fd00:1::/64']);

describe('client address resolution', () => {
  it('uses the socket address for an untrusted peer', () => {
    expect(resolve('203.0.113.5', '10.0.0.1')).toBe('203.0.113.5');
    expect(createClientIpResolver([])('172.31.250.2', '10.0.0.1')).toBe('172.31.250.2');
  });
  it('takes the right-most untrusted hop from a trusted proxy', () => {
    expect(resolve('172.31.250.2', '1.1.1.1, 203.0.113.5')).toBe('203.0.113.5');
    expect(resolve('::ffff:172.31.250.2', ['1.1.1.1', '203.0.113.5'])).toBe('203.0.113.5');
    expect(resolve('fd00:1::9', '2001:db8::1, fd00:1::2')).toBe('2001:db8::1');
  });
  it('falls back to the proxy address when the header is missing or malformed', () => {
    for (const header of [undefined, '', 'unknown', '203.0.113.5, not-an-ip']) {
      expect(resolve('172.31.250.2', header)).toBe('172.31.250.2');
    }
  });
  it('refuses invalid or very broad trust configuration', () => {
    for (const entry of ['0.0.0.0/0', '10.0.0.0/8', '::/0', 'proxy', '1.2.3.4/33', '1.2.3.4/x', '1.2.3.4/24/1']) {
      expect(() => createClientIpResolver([entry]), entry).toThrow();
    }
  });
});
