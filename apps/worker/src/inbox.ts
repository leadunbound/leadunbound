/** P06: new mail of the test mailbox into the database, where the stop rules are applied. */
import type { PrismaClient } from '@osp/database';
import { asksToStop, newText, replyLabel } from '@osp/shared';
import type { InboundMail, Transport } from './mail.js';

/** Well formed after the cut: half a character would be refused by the database, at every retry. */
const clip = (text: string, length: number) => text.replaceAll('\0', '').slice(0, length).replace(/\p{Surrogate}/gu, '\uFFFD');

const record = (mail: InboundMail) => ({
  messageId: clip(mail.messageId, 998), from: clip(mail.from, 320), subject: clip(mail.subject, 500), body: clip(mail.text, 20_000), refs: mail.refs, own: mail.own, authenticated: mail.authenticated === true,
  label: replyLabel(mail), stop: !mail.bounce && asksToStop(mail.subject, newText(mail.text)), bounce: !!mail.bounce, permanent: !!mail.bounce?.permanent,
  ...(mail.bounce?.recipient ? { from: mail.bounce.recipient } : {}),
});

/** Throws when the mailbox cannot be read: a send must not go ahead on an unread mailbox. */
export async function syncInbox(db: PrismaClient, transport: Transport): Promise<void> {
  const [cursor] = await db.$queryRaw<{ uid_validity: string; last_uid: bigint }[]>`SELECT * FROM inbox_cursor_get(${transport.name})`;
  const { validity, mails } = await transport.fetch(cursor ? { validity: cursor.uid_validity, uid: Number(cursor.last_uid) } : null);
  for (const mail of mails) {
    await db.$queryRaw`SELECT inbox_ingest(${JSON.stringify(record(mail))}::jsonb)`;
    await db.$queryRaw`SELECT inbox_cursor_set(${transport.name}, ${validity}, ${mail.uid}::bigint)::text`;
  }
}
