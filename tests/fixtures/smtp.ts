/** A local SMTP server for tests: STARTTLS or implicit TLS with a throwaway certificate. It delivers nowhere. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer, TLSSocket } from 'node:tls';

export interface Received { from: string; to: string[]; data: string; secure: boolean }

export function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'osp-smtp-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const pair = { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  rmSync(dir, { recursive: true });
  return pair;
}

export async function smtpServer(tls: { key: string; cert: string }, mode: 'starttls' | 'implicit' | 'plain') {
  const received: Received[] = [];
  /** Every command line, and whether it came over TLS. */
  const commands: Array<{ line: string; secure: boolean }> = [];
  const sockets = new Set<Socket>();

  function talk(socket: Socket, secure: boolean, greet: boolean) {
    sockets.add(socket);
    socket.on('error', () => {});
    let buffer = '';
    let message: Received = { from: '', to: [], data: '', secure };
    let data = false;
    const say = (line: string) => socket.write(line + '\r\n');
    if (greet) say('220 localhost');
    const receive = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === '.') {
            data = false;
            received.push(message);
            message = { from: '', to: [], data: '', secure };
            say('250 queued');
          } else message.data += line + '\n';
          continue;
        }
        commands.push({ line, secure });
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') say(['250-localhost', ...(mode === 'starttls' && !secure ? ['250-STARTTLS'] : []), '250 AUTH PLAIN'].join('\r\n'));
        else if (verb === 'STARTTLS' && mode === 'starttls') {
          say('220 go');
          socket.removeListener('data', receive);
          talk(new TLSSocket(socket, { isServer: true, ...tls }), true, false);
          return;
        } else if (verb === 'AUTH') say('235 ok');
        else if (verb === 'MAIL') { message.from = /<(.*)>/.exec(line)?.[1] ?? ''; say('250 ok'); }
        else if (verb === 'RCPT') { message.to.push(/<(.*)>/.exec(line)?.[1] ?? ''); say('250 ok'); }
        else if (verb === 'DATA') { data = true; say('354 go'); }
        else if (verb === 'QUIT') { say('221 bye'); socket.end(); }
        else say('502 no');
      }
    };
    socket.on('data', receive);
  }

  const server: Server = mode === 'implicit' ? createTlsServer(tls, (socket) => talk(socket, true, true)) : createServer((socket) => talk(socket, false, true));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as { port: number }).port,
    received,
    commands,
    close: () => new Promise<void>((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => done());
    }),
  };
}
