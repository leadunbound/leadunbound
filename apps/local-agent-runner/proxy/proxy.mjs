/**
 * ADR-036 section 3.1: the egress proxy of one job. CONNECT only, to the listed name and port. It resolves the name
 * itself, refuses any answer that is not a public address, and connects to the address it checked. It sees ciphertext.
 *
 * Usage: node proxy.mjs '{"allow":["host:443"],"deny":["address of the runner host"]}'
 *        node proxy.mjs probe <host> <port>   (exit 0 if it can be reached)
 */
import { lookup as resolve } from 'node:dns/promises';
import { createServer } from 'node:http';
import { BlockList, connect, isIP } from 'node:net';
import { fileURLToPath } from 'node:url';

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(address, prefix, 'ipv6');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  // Only global unicast. That also leaves out loopback, link-local, unique-local and IPv4 written as IPv6.
  return family === 6 && global6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

const resolveAll = async (name) => (await resolve(name, { all: true, verbatim: true })).map((one) => one.address);

export function createProxy({ allow, deny = [], lookup = resolveAll, dial = (address, port) => connect(port, address) }) {
  const allowed = new Set(allow);
  const host = new BlockList();
  for (const address of deny) if (isIP(address)) host.addAddress(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
  const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

  const server = createServer((request, response) => {
    response.writeHead(405, { Connection: 'close' }).end();
  });
  server.on('connect', async (request, client, head) => {
    client.on('error', () => {});
    const target = request.url ?? '';
    if (!allowed.has(target)) return refuse(client, '403 Forbidden');
    const at = target.lastIndexOf(':');
    let addresses;
    try {
      addresses = await lookup(target.slice(0, at));
    } catch {
      return refuse(client, '502 Bad Gateway');
    }
    const usable = addresses.length > 0 && addresses.every((address) => isPublic(address) && !host.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6'));
    if (!usable) return refuse(client, '403 Forbidden');
    const upstream = dial(addresses[0], Number(target.slice(at + 1)));
    let open = false;
    upstream.on('error', () => (open ? client.destroy() : refuse(client, '502 Bad Gateway')));
    upstream.once('connect', () => {
      open = true;
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.on('close', () => upstream.destroy());
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'probe') {
    const socket = connect({ host: process.argv[3], port: Number(process.argv[4]), timeout: 1500 });
    const end = (code) => {
      socket.destroy();
      process.exit(code);
    };
    socket.on('connect', () => end(0));
    socket.on('timeout', () => end(1));
    socket.on('error', () => end(1));
  } else {
    // Listens only on its address in the job's network, where it is known by this name.
    const { address } = await resolve('osp-proxy', { family: 4 });
    createProxy(JSON.parse(process.argv[2])).listen(3128, address, () => console.log('ready'));
  }
}
