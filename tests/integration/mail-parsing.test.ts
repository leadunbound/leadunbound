/** DEMO P06: what the parsing of inbound mail must hold up to, against a real IMAP server (GreenMail). Untrusted input. */
import { createRequire } from 'node:module';
import { testServer } from '@osp/worker';
import { beforeAll, expect, it } from 'vitest';
import { mailPorts } from './env.js';

const { createTransport } = createRequire(new URL('../../apps/worker/package.json', import.meta.url))('nodemailer') as typeof import('../../apps/worker/node_modules/@types/nodemailer/index.js');
const server = { host: '127.0.0.1', smtpPort: mailPorts.smtp, imapPort: mailPorts.imap, user: 'demo@example.test', password: 'test-only-mail' };
const OURS = '00000000-0000-4000-8000-000000000001';
const smtp = createTransport({ host: server.host, port: server.smtpPort, secure: false, ignoreTLS: true });

beforeAll(async () => {
  await fetch(`http://127.0.0.1:${mailPorts.web}/api/mail/purge`, { method: 'POST' });
});

/** Delivers the raw message and reads it back as the worker does. */
async function parsed(lines: string[], subject = 'Re: DEMO') {
  const id = `<${crypto.randomUUID()}@elsewhere.test>`;
  const raw = [`From: buyer@example.test`, 'To: demo@example.test', `Subject: ${subject}`, `Message-ID: ${id}`, `In-Reply-To: <${OURS}@example.test>`, 'MIME-Version: 1.0', ...lines].join('\r\n');
  await smtp.sendMail({ envelope: { from: 'buyer@example.test', to: ['demo@example.test'] }, raw });
  const started = Date.now();
  const mail = (await testServer(server).fetch(null)).mails.find((one) => one.messageId === id);
  await fetch(`http://127.0.0.1:${mailPorts.web}/api/mail/purge`, { method: 'POST' });
  expect(mail, 'the message is read').toBeDefined();
  expect(Date.now() - started, 'in bounded time').toBeLessThan(5_000);
  return mail!;
}
const multipart = (type: string, parts: string[][], boundary = 'b') => [`Content-Type: multipart/${type}; boundary=${boundary}`, '', ...parts.flatMap((part) => [`--${boundary}`, ...part]), `--${boundary}--`, ''];
const encoded = (charset: string, bytes: Buffer) => [`Content-Type: text/plain; charset=${charset}`, 'Content-Transfer-Encoding: base64', '', bytes.toString('base64')];

it('reads the thread reference and decodes transfer encodings and character sets', async () => {
  // "Καλημέρα" in ISO-8859-7, the legacy Greek character set.
  const greek = await parsed(encoded('iso-8859-7', Buffer.from([0xca, 0xe1, 0xeb, 0xe7, 0xec, 0xdd, 0xf1, 0xe1])));
  expect(greek.text.trim()).toBe('Καλημέρα');
  expect(greek.refs).toEqual([OURS]);
  const quoted = await parsed(['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'Please don=E2=80=99t con=', 'tact me'], '=?utf-8?B?zpHPgM6szr3PhM63z4POtw==?=');
  expect(quoted.text.trim()).toBe('Please don’t contact me');
  expect(quoted.subject).toBe('Απάντηση');
});

it('takes the message text and never an attachment', async () => {
  const mail = await parsed(multipart('mixed', [
    ['Content-Type: text/plain', 'Content-Disposition: attachment; filename=a.txt', '', 'unsubscribe'],
    ['Content-Type: text/plain', '', 'Sounds good.'],
    ['Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=../../etc/passwd', '', 'x'],
  ]));
  expect(mail.text.trim()).toBe('Sounds good.');
});

it('reduces an HTML-only message to text, entities included', async () => {
  const mail = await parsed(['Content-Type: text/html; charset=utf-8', '', '<style>p{}</style><p>Please don&#39;t contact&nbsp;me &amp; my team.</p><script>steal()</script><img src=x onerror=1>']);
  expect(mail.text).toContain("Please don't contact me & my team.");
  expect(mail.text).not.toMatch(/<|steal|p\{\}/);
});

it('stays fast on markup built to make a parser backtrack', async () => {
  const mail = await parsed(['Content-Type: text/html', '', ...Array<string>(120).fill('<'.repeat(900)), ...Array<string>(60).fill('<br'.repeat(300))]);
  expect(mail.text.length).toBeLessThanOrEqual(100_000);
});

it('reads at most 100,000 bytes of a part', async () => {
  const mail = await parsed(['Content-Type: text/plain', '', ...Array<string>(3_000).fill('a'.repeat(100))]);
  expect(Buffer.byteLength(mail.text)).toBeLessThanOrEqual(100_000);
});

it('survives deep nesting and a structure it cannot read', async () => {
  let inner = ['Content-Type: text/plain', '', 'deep'];
  for (let i = 0; i < 100; i++) inner = multipart('mixed', [inner], 'n' + i);
  await parsed(inner);
  // Whatever the server makes of it, the thread reference is kept, so the reply still stops its sequence.
  expect((await parsed(['Content-Type: multipart/mixed', '', 'no boundary at all'])).refs).toEqual([OURS]);
  await parsed(['Content-Type: text/plain; charset=nonsense-9999', 'Content-Transfer-Encoding: base64', '', '!!!not base64!!!']);
});

const report = (status: string) => [
  ['Content-Type: text/plain', '', 'Could not deliver.'],
  ['Content-Type: message/delivery-status', '', 'Reporting-MTA: dns; mail.test', '', 'Final-Recipient: rfc822; buyer@example.test', 'Action: failed', `Status: ${status}`, ''],
  ['Content-Type: text/rfc822-headers', '', `Message-ID: <${OURS}@example.test>`, ''],
];

it('takes a bounce only from a delivery report, not from one attached to a reply', async () => {
  expect((await parsed(multipart('report; report-type=delivery-status', report('5.1.1')))).bounce).toEqual({ permanent: true, recipient: 'buyer@example.test' });
  expect((await parsed(multipart('report; report-type=delivery-status', report('4.2.2')))).bounce).toMatchObject({ permanent: false });
  // Otherwise an attachment would hide the request in the reply itself.
  const forwarded = await parsed(multipart('mixed', [['Content-Type: text/plain', '', 'Please unsubscribe me.'], multipart('report; report-type=delivery-status', report('5.1.1'), 'inner')]));
  expect(forwarded.bounce).toBeNull();
  expect(forwarded.text).toContain('unsubscribe');
});
