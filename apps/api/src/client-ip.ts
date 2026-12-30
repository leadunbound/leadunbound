import { BlockList, isIP } from 'node:net';

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');
const unmap = (address: string) => (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address);

/**
 * Resolves the address used for rate limiting. X-Forwarded-For is believed only
 * when the TCP peer is a configured proxy, and then only the right-most entry
 * that is not itself a proxy: entries further left are whatever the client sent.
 */
export function createClientIpResolver(trustedProxies: readonly string[]) {
  const trusted = new BlockList();
  for (const entry of trustedProxies) {
    const [address = '', prefix, extra] = entry.split('/');
    if (!isIP(address) || extra !== undefined) throw new Error(`Invalid trusted proxy: ${entry}`);
    if (prefix === undefined) {
      trusted.addAddress(address, family(address));
      continue;
    }
    const bits = Number(prefix);
    // A very wide range would let ordinary clients choose their own address.
    if (!/^\d+$/.test(prefix) || bits < (family(address) === 'ipv6' ? 48 : 16) || bits > (family(address) === 'ipv6' ? 128 : 32)) {
      throw new Error(`Invalid or overly broad trusted proxy: ${entry}`);
    }
    trusted.addSubnet(address, bits, family(address));
  }
  const isTrusted = (address: string) => trusted.check(address, family(address));

  return (remoteAddress: string | undefined, forwardedFor: string | string[] | undefined): string => {
    const peer = unmap(remoteAddress ?? '');
    if (!isIP(peer) || !isTrusted(peer)) return peer;
    const hops = [forwardedFor ?? []].flat().join(',').split(',');
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = unmap((hops[i] ?? '').trim());
      if (!isIP(hop)) break;
      if (!isTrusted(hop)) return hop;
    }
    return peer;
  };
}
