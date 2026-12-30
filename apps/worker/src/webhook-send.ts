/**
 * P06: signed outgoing webhooks, signed as incoming ones are (ADR-035). HTTPS to a public address only, no redirect,
 * nothing read from the answer but its status. Off unless the operator switches it on.
 */
import { createHmac, type KeyObject } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { PrismaClient } from '@osp/database';
import { openCredential } from '@osp/shared/credential-envelope';
import { publicAddress, USER_AGENT, type FetchOptions } from './safe-fetch.js';

/**
 * For tests only: a local receiver behind a public-looking name, without TLS unless `tls` is given, and then verified
 * against that authority alone. No environment variable sets it.
 */
export type WebhookTestReceiver = Pick<FetchOptions, 'resolve' | 'dial'> & { tls?: { ca?: string } };
const TIMEOUT_MS = 10_000;

interface Due {
  id: string; workspace_id: string; endpoint_id: string; event_id: string; body: string; url: string;
  ciphertext: Uint8Array; wrapped_key: Uint8Array; key_id: string; algorithm: string;
}

async function post(due: Due, secret: string, test: WebhookTestReceiver | undefined): Promise<number> {
  const url = new URL(due.url);
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('blocked_url');
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const address = await publicAddress(url, { kind: 'json', resolve: test?.resolve }, signal);
  const connect = test?.dial?.(address, 443) ?? { address, port: 443 };
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.${due.event_id}.${due.body}`).digest('hex');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    const plain = test !== undefined && test.tls === undefined;
    const request = (plain ? http : https).request({
      host: connect.address, port: connect.port, method: 'POST', path: url.pathname + url.search, agent: false, signal,
      ...(plain ? {} : { rejectUnauthorized: true, servername: hostname, ...(test?.tls?.ca ? { ca: test.tls.ca } : {}) }),
      headers: {
        host: url.host, 'user-agent': USER_AGENT, 'content-type': 'application/json', 'content-length': Buffer.byteLength(due.body),
        'x-osp-timestamp': timestamp, 'x-osp-event-id': due.event_id, 'x-osp-signature': `v1=${signature}`,
      },
    }, (response) => {
      resolve(response.statusCode ?? 0);
      response.destroy();
    });
    request.on('error', reject);
    request.end(due.body);
  });
}

export async function deliverWebhooks(db: PrismaClient, privateKey: KeyObject, test?: WebhookTestReceiver): Promise<void> {
  const due = await db.$queryRaw<Due[]>`SELECT * FROM webhook_claim(10)`;
  await Promise.all(due.map(async (one) => {
    let status = 0;
    try {
      const secret = openCredential([privateKey], { workspaceId: one.workspace_id, providerId: one.endpoint_id, credentialId: one.endpoint_id, version: 1 },
        { ciphertext: one.ciphertext, wrappedKey: one.wrapped_key, keyId: one.key_id, algorithm: one.algorithm });
      status = await post(one, secret, test);
    } catch {
      // Recorded as a failed attempt; the reason may name a host or a key, so it is not logged.
    }
    await db.$queryRaw`SELECT webhook_finish(${one.id}::uuid, ${status >= 200 && status < 300}, ${status || null}::int)::text`;
  }));
}
