/** Outbound requests only. Certificates are verified, no redirect is followed, and an answer has a size limit. */
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { rootCertificates } from 'node:tls';
import { RUNNER_LIMITS, RUNNER_PROTOCOL, RUNNER_PROTOCOL_HEADER } from '@osp/shared';

export interface Answer {
  status: number;
  body: unknown;
}

export type Send = (path: string, body: unknown, token?: string) => Promise<Answer>;

const TIMEOUT_MS = RUNNER_LIMITS.waitMs + 15_000;

export function createSend(apiUrl: string, extraCa?: string): Send {
  const base = new URL(apiUrl);
  return (path, body, token) =>
    new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify(body));
      const url = new URL(`/api/v1/runners/${path}`, base);
      const call = (url.protocol === 'https:' ? https : http)(
        url,
        {
          method: 'POST',
          ...(extraCa ? { ca: [...rootCertificates, extraCa] } : {}),
          headers: {
            'content-type': 'application/json',
            'content-length': payload.length,
            [RUNNER_PROTOCOL_HEADER]: String(RUNNER_PROTOCOL),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
        (response) => {
          const parts: Buffer[] = [];
          let size = 0;
          response.on('data', (part: Buffer) => {
            size += part.length;
            if (size > RUNNER_LIMITS.jobBytes) call.destroy(new Error('the answer is too large'));
            else parts.push(part);
          });
          response.on('error', reject);
          response.on('end', () => {
            try {
              const text = Buffer.concat(parts).toString('utf8');
              resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null });
            } catch {
              reject(new Error('the answer is not JSON'));
            }
          });
        },
      );
      call.on('error', reject);
      call.end(payload);
    });
}
