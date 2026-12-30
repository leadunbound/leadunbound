import { BlockList, isIP } from 'node:net';

export type AddressClass = 'loopback' | 'private' | 'public' | 'forbidden';

function list(family: 'ipv4' | 'ipv6', ranges: readonly string[]): BlockList {
  const block = new BlockList();
  for (const range of ranges) {
    const [address, prefix] = range.split('/') as [string, string];
    block.addSubnet(address, Number(prefix), family);
  }
  return block;
}

const rules = {
  ipv4: {
    forbidden: list('ipv4', [
      '0.0.0.0/8', '100.64.0.0/10', '168.63.129.16/32', '169.254.0.0/16', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24',
      '192.31.196.0/24', '192.52.193.0/24', '192.175.48.0/24',
      '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
    ]),
    loopback: list('ipv4', ['127.0.0.0/8']),
    private: list('ipv4', ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']),
  },
  ipv6: {
    forbidden: list('ipv6', ['fd00:ec2::/32', 'fd20:ce::254/128', '2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20']),
    loopback: list('ipv6', ['::1/128']),
    private: list('ipv6', ['fc00::/7']),
  },
};
const globalUnicast = list('ipv6', ['2000::/3']);

export function classifyAddress(address: string): AddressClass {
  const version = isIP(address);
  if (version === 0 || address.includes('%')) return 'forbidden';
  const family = version === 4 ? 'ipv4' : 'ipv6';
  const { forbidden, loopback, private: internal } = rules[family];
  if (forbidden.check(address, family)) return 'forbidden';
  if (loopback.check(address, family)) return 'loopback';
  if (internal.check(address, family)) return 'private';
  if (family === 'ipv6' && !globalUnicast.check(address, family)) return 'forbidden';
  return 'public';
}
