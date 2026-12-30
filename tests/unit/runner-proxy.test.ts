/** ADR-036 section 3.1: the only way out of a job's network. It decides by name and port, then by the address. */
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain script: it is copied into the proxy image as it is
import { createProxy, isPublic } from '../../apps/local-agent-runner/proxy/proxy.mjs';

const open: Array<{ close: () => void }> = [];
afterEach(() => open.splice(0).forEach((server) => server.close()));
const listen = async (server: Server) => {
  open.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};
const ask = (port: number, head: string) =>
  new Promise<string>((done) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(head));
    let answer = '';
    socket.on('data', (part) => {
      answer += part;
      if (answer.includes('\r\n\r\n') && (!answer.startsWith('HTTP/1.1 200') || answer.includes('hello'))) socket.destroy();
    });
    socket.on('close', () => done(answer));
    socket.on('error', () => done(answer));
  });
const tunnel = (port: number, target: string) => ask(port, `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);

describe('address check', () => {
  it('lets through public addresses only', () => {
    for (const address of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublic(address), address).toBe(true);
    for (const address of [
      '127.0.0.1', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255',
      '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
      '64:ff9b::7f00:1', '2001:db8::1', '2002:7f00:1::', 'not-an-address',
    ]) {
      expect(isPublic(address), address).toBe(false);
    }
  });
});

describe('the proxy', () => {
  async function started(answers: Record<string, string[]>, deny: string[] = []) {
    const upstream = await listen(createServer((socket) => socket.end('hello')));
    const connected: Array<[string, number]> = [];
    const proxy = createProxy({
      allow: ['api.example.test:443', 'gone.example.test:443'],
      deny,
      lookup: async (name: string) => answers[name] ?? Promise.reject(new Error('no such name')),
      // The stand-in records the address it was given and answers from this process.
      dial: (address: string, port: number) => {
        connected.push([address, port]);
        return connect(upstream, '127.0.0.1');
      },
    });
    return { port: await listen(proxy), connected };
  }

  it('tunnels an allowed name to the address it resolved itself', async () => {
    const { port, connected } = await started({ 'api.example.test': ['93.184.216.34'] });
    expect(await tunnel(port, 'api.example.test:443')).toMatch(/^HTTP\/1\.1 200[\s\S]*hello/);
    expect(connected).toEqual([['93.184.216.34', 443]]);
  });

  it('refuses another name, another port, an address, and anything that is not CONNECT', async () => {
    const { port, connected } = await started({ 'api.example.test': ['93.184.216.34'] });
    for (const target of ['other.example.test:443', 'api.example.test:80', '93.184.216.34:443', 'API.EXAMPLE.TEST.:443', 'api.example.test.other.test:443']) {
      expect(await tunnel(port, target), target).toMatch(/^HTTP\/1\.1 403/);
    }
    expect(await ask(port, 'GET http://api.example.test/ HTTP/1.1\r\nHost: api.example.test\r\n\r\n')).toMatch(/^HTTP\/1\.1 405/);
    expect(connected).toEqual([]);
  });

  it('refuses an allowed name that resolves to a private or host address, even among public ones', async () => {
    for (const [addresses, deny] of [[['93.184.216.34', '10.0.0.5'], []], [['127.0.0.1'], []], [['93.184.216.34'], ['93.184.216.34']], [[], []]] as Array<[string[], string[]]>) {
      const { port, connected } = await started({ 'api.example.test': addresses }, deny);
      expect(await tunnel(port, 'api.example.test:443'), addresses.join()).toMatch(/^HTTP\/1\.1 403/);
      expect(connected).toEqual([]);
    }
    const { port } = await started({});
    expect(await tunnel(port, 'gone.example.test:443')).toMatch(/^HTTP\/1\.1 502/);
  });
});
