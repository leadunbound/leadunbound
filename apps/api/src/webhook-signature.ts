/**
 * SF-16 (ADR-035): webhook secrets are derived, never stored, and requests are signed with them. Pure.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** How far a signed timestamp may differ from this server's clock, either way. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * The secret of one source at one version. The label and the JSON list keep it apart from any other use of the key
 * and make every part unambiguous. A new version is a new secret.
 */
export const webhookSecret = (key: string, workspaceId: string, sourceId: string, version: number): string =>
  createHmac('sha256', key).update(JSON.stringify(['osp-webhook-secret-v1', workspaceId, sourceId, version])).digest('base64url');

/** `v1=` and the HMAC of the timestamp, event id and the body's bytes as sent. */
export const webhookSignature = (secret: string, timestamp: string, eventId: string, body: Buffer): string =>
  `v1=${createHmac('sha256', secret).update(`${timestamp}.${eventId}.`).update(body).digest('hex')}`;

/** In constant time for a signature of the right length; the length itself is public. */
export function signatureMatches(secret: string, timestamp: string, eventId: string, body: Buffer, given: string): boolean {
  const expected = Buffer.from(webhookSignature(secret, timestamp, eventId, body));
  const received = Buffer.from(given);
  return received.length === expected.length && timingSafeEqual(received, expected);
}
