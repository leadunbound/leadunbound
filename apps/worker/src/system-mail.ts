/** G2: sends the account mail the API queued. The API names an account and a token; the link is built here. */
import type { PrismaClient } from '@osp/database';
import type { SystemSend } from './mail.js';

const TEXT = {
  password_reset: { path: '/password-reset/confirm', subject: 'Reset your password', line: 'Someone asked to reset the password of your account. To choose a new one, open:' },
  email_verification: { path: '/verify-email', subject: 'Verify your email address', line: 'To confirm that this address is yours, open:' },
} as const;

export async function sendSystemMail(db: PrismaClient, send: SystemSend, appUrl: string): Promise<void> {
  // One at a time, so that a slow server never holds messages that have already left the queue.
  for (let sent = 0; sent < 10; sent++) {
    const [due] = await db.$queryRaw<Array<{ id: string; recipient: string; kind: keyof typeof TEXT; token: string }>>`SELECT * FROM system_mail_take(1)`;
    if (!due) return;
    const { path, subject, line } = TEXT[due.kind];
    const result = await send({ to: due.recipient, subject, body: `${line}\n\n${appUrl}${path}#${due.token}\n\nThe link works once, for 30 minutes. If you did not ask for this, ignore this message.`, id: due.id });
    // Neither the address nor the link is logged.
    if (result !== 'accepted') console.error('An account message was not accepted by the mail server');
  }
}
