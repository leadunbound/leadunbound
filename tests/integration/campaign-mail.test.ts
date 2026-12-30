/** DEMO synthetic: verified TLS to a real SMTP and IMAP server (GreenMail), behind a TLS endpoint with its own certificate. */
import { connect, type Socket } from 'node:net';
import { createServer } from 'node:tls';
import { secureServer, type CampaignMailConfig } from '@osp/worker';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { certificate } from '../fixtures/smtp.js';
import { mailPorts } from './env.js';

const tls = certificate();
const open = new Set<Socket>();
const endpoints: Array<ReturnType<typeof createServer>> = [];
async function endpoint(port: number) {
  const server = createServer(tls, (client) => {
    const upstream = connect(port, '127.0.0.1');
    open.add(client).add(upstream);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  server.on('tlsClientError', () => {});
  endpoints.push(server);
  return new Promise<number>((done) => server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port)));
}

let config: CampaignMailConfig;
beforeAll(async () => {
  await fetch(`http://127.0.0.1:${mailPorts.web}/api/mail/purge`, { method: 'POST' });
  config = {
    external: false, user: 'demo@example.test', password: 'test-only-mail', from: 'demo@example.test', ca: tls.cert,
    smtp: { host: 'localhost', port: await endpoint(mailPorts.smtp), tls: 'implicit' },
    imap: { host: 'localhost', port: await endpoint(mailPorts.imap), tls: 'implicit' },
  };
});
afterAll(() => {
  for (const socket of open) socket.destroy();
  for (const server of endpoints) server.close();
});

const id = crypto.randomUUID();
const message = { from: 'Demo Sender <demo@example.test>', to: 'buyer@example.test', subject: 'DEMO over TLS', body: 'DEMO', headers: { 'Message-ID': `<${id}@example.test>` }, idempotencyKey: id };

it('sends over verified TLS and reads its own copy back, once, also after the server numbers its mail anew', async () => {
  const server = secureServer(config);
  expect(await server.send(message)).toBe('accepted');
  const first = await server.fetch(null);
  expect(first.mails).toMatchObject([{ own: true, messageId: `<${id}@example.test>`, authenticated: false }]);
  const read = { validity: first.validity, uid: first.mails[0]!.uid };
  expect((await server.fetch(read)).mails).toEqual([]);
  // R-48: a server that was emptied and kept its validity value counts from the start again.
  expect((await server.fetch({ ...read, uid: read.uid + 100 })).mails).toHaveLength(1);
});

it('sends and reads nothing when the certificate does not verify', async () => {
  const server = secureServer({ ...config, ca: certificate().cert });
  expect(await server.send(message)).not.toBe('accepted');
  await expect(server.fetch(null)).rejects.toThrow();
});

it('gives no password to a server that does not offer TLS', async () => {
  const server = secureServer({ ...config, smtp: { host: 'localhost', port: mailPorts.smtp, tls: 'starttls' }, imap: { host: 'localhost', port: mailPorts.imap, tls: 'starttls' } });
  expect(await server.send(message)).not.toBe('accepted');
  await expect(server.fetch(null)).rejects.toThrow();
});
