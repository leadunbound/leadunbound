/**
 * Ways out, all of them the operator's. The local test mailbox (P06): plain text, a loopback or private address only.
 * The campaign mailbox: SMTP and IMAP over verified TLS, off unless switched on, and on a public address only with a
 * second switch. Account mail: a separate SMTP server over TLS, off unless switched on. Who may receive campaign mail
 * is decided by the send guard, not here. Everything read from a mailbox is untrusted.
 */
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { classifyAddress } from '@osp/ai-gateway';
import { DEMO_SENDER } from '@osp/shared';
import { ImapFlow, type MessageStructureObject } from 'imapflow';
import { createTransport } from 'nodemailer';

export interface MailServer { host: string; smtpPort: number; imapPort: number; user: string; password: string }

export interface DemoMessage {
  from: string; to: string; subject: string; body: string; headers: Record<string, string>; idempotencyKey: string;
}
export type DeliveryResult = 'accepted' | 'timeout' | 'timeout_found' | 'timeout_absent' | 'rejected';
export type DemoMailbox = (message: DemoMessage) => DeliveryResult | Promise<DeliveryResult>;

export interface InboundMail {
  uid: number; messageId: string; from: string; subject: string; text: string;
  /** Our message ids named by the thread headers, or by a bounce's copy of the original. */
  refs: string[];
  own: boolean; autoSubmitted: boolean;
  /** The receiving server confirms the sender's domain (R-46). Absent means not. */
  authenticated?: boolean; bounce: { permanent: boolean; recipient: string | null } | null;
}
export interface InboxCursor { validity: string; uid: number }
export interface Transport {
  /** Names the mailbox the cursor belongs to. */
  name: string;
  send: DemoMailbox;
  fetch(cursor: InboxCursor | null): Promise<{ validity: string; mails: InboundMail[] }>;
}

/** Without a test server: nothing leaves the process and nothing arrives. */
export const sink: Transport = { name: 'sink', send: () => 'accepted', fetch: async () => ({ validity: 'sink', mails: [] }) };

const OURS = /<([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})@example\.test>/gi;
const ids = (text: string) => [...text.matchAll(OURS)].map((match) => match[1]!.toLowerCase());
const MAX_PART = 100_000;
const MAX_MAILS = 50;
const WAIT_MS = 4_000;
/** A provider on the internet answers more slowly than a test server beside the worker. */
const SYSTEM_WAIT_MS = 10_000;

async function localAddress(host: string): Promise<string> {
  const found = await lookup(host, { all: true, verbatim: true });
  if (!found.length || !found.every(({ address }) => ['loopback', 'private'].includes(classifyAddress(address)))) throw new Error('The test mailbox must be a local address');
  return found[0]!.address;
}

/** The operator's SMTP server for account mail only. Campaigns never use it (docs/EMAIL.md). */
export interface SystemMailConfig { host: string; port: number; tls: 'starttls' | 'implicit'; user: string; password: string; from: string; ca?: string }
export type SystemSend = (message: { to: string; subject: string; body: string; id: string }) => Promise<DeliveryResult>;

/** Off unless switched on exactly; switched on and incomplete stops the worker rather than sending some other way. */
export function systemMailConfig(env: Record<string, string | undefined>): SystemMailConfig | undefined {
  if (env.SYSTEM_MAIL_ENABLED !== 'true') return undefined;
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required when SYSTEM_MAIL_ENABLED is true`);
    return value;
  };
  const port = Number(env.SYSTEM_MAIL_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SYSTEM_MAIL_PORT must be a port number');
  const tls = env.SYSTEM_MAIL_TLS || (port === 465 ? 'implicit' : 'starttls');
  if (tls !== 'starttls' && tls !== 'implicit') throw new Error('SYSTEM_MAIL_TLS must be starttls or implicit');
  const from = required('SYSTEM_MAIL_FROM');
  if (!/^[^\s<>@,]+@[^\s<>@,]+$/.test(from)) throw new Error('SYSTEM_MAIL_FROM must be one plain address');
  // The links carry one-time tokens to real people.
  if (!required('APP_URL').startsWith('https://')) throw new Error('APP_URL must use https when system mail is on');
  return {
    host: required('SYSTEM_MAIL_HOST'), port, tls, from, user: required('SYSTEM_MAIL_USER'), password: required('SYSTEM_MAIL_PASSWORD'),
    ...(env.SYSTEM_MAIL_CA_FILE ? { ca: readFileSync(env.SYSTEM_MAIL_CA_FILE, 'utf8') } : {}),
  };
}

/** TLS with a verified certificate, or nothing is sent: there is no plain-text fallback. */
export function systemSmtp(config: SystemMailConfig): SystemSend {
  return async ({ to, subject, body, id }) => {
    const domain = config.from.slice(config.from.indexOf('@') + 1);
    const transport = createTransport({
      host: config.host, port: config.port, secure: config.tls === 'implicit', requireTLS: true, name: domain,
      auth: { user: config.user, pass: config.password },
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(config.ca ? { ca: config.ca } : {}) },
      connectionTimeout: SYSTEM_WAIT_MS, greetingTimeout: SYSTEM_WAIT_MS, socketTimeout: SYSTEM_WAIT_MS, disableFileAccess: true, disableUrlAccess: true,
    });
    try {
      const sent = await transport.sendMail({ from: config.from, to, subject, text: body, messageId: `<${id}@${domain}>` });
      return sent.rejected.length ? 'rejected' : 'accepted';
    } catch (error) {
      const { responseCode, command } = error as { responseCode?: number; command?: string };
      return responseCode || command === 'CONN' ? 'rejected' : 'timeout';
    } finally {
      transport.close();
    }
  };
}

function parts(node: MessageStructureObject | undefined): MessageStructureObject[] {
  return node ? [node, ...(node.childNodes ?? []).flatMap(parts)] : [];
}

/** A bounce as RFC 3464 describes it. A forged one can only stop sending. */
export function deliveryStatus(report: string): { permanent: boolean; recipient: string | null } | null {
  if (!/^action:\s*failed/im.test(report)) return null;
  return {
    permanent: /^status:\s*5\./im.test(report),
    recipient: /^final-recipient:\s*rfc822;\s*<?([^\s>]+@[^\s>]+)>?/im.exec(report)?.[1]?.toLowerCase() ?? null,
  };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * The readable text of an HTML part, without markup, scripts or styles. One pass over the input: a pattern that
 * backtracks would let a message hold the worker.
 */
export function htmlText(html: string): string {
  const [first = '', ...pieces] = html.split('<');
  const out = [first];
  let skipping = '';
  for (const piece of pieces) {
    const end = piece.indexOf('>');
    const [, closing, name = ''] = /^\s*(\/?)([a-z0-9]*)/i.exec(piece.slice(0, 20)) ?? [];
    const tag = name.toLowerCase();
    if (skipping) {
      if (!closing || tag !== skipping || end < 0) continue;
      skipping = '';
    } else if (end < 0) {
      out.push(' ', piece);
      continue;
    } else if (!closing && (tag === 'script' || tag === 'style')) {
      skipping = tag;
      continue;
    }
    out.push(tag === 'br' || (closing && ['p', 'div', 'li', 'tr'].includes(tag)) ? '\n' : ' ', piece.slice(end + 1));
  }
  return out.join('').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const point = Number(code[1]?.toLowerCase() === 'x' ? `0x${code.slice(2)}` : code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

async function read(client: ImapFlow, uid: number, part: string | undefined): Promise<string> {
  // A message that is not multipart has one unnamed part.
  const { content } = await client.download(String(uid), part ?? '1', { uid: true, maxBytes: MAX_PART });
  if (!content) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of content) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8').replaceAll('\0', '');
}

/** One message, as far as it can be read. Without `body`, only its envelope and thread headers. */
async function inbound(client: ImapFlow, validity: string, uid: number, body: boolean, mailbox: Mailbox): Promise<InboundMail | null> {
  const item = await client.fetchOne(String(uid), { uid: true, envelope: true, headers: ['auto-submitted', 'in-reply-to', 'references', 'authentication-results'], bodyStructure: body }, { uid: true });
  if (!item) return null;
  const all = parts(item.bodyStructure);
  const plain = all.find((one) => one.type === 'text/plain' && one.disposition !== 'attachment');
  const html = all.find((one) => one.type === 'text/html' && one.disposition !== 'attachment');
  const text = plain ? await read(client, uid, plain.part) : html ? htmlText(await read(client, uid, html.part)) : '';
  // Only a message that is itself a report is a bounce: one attached to a reply must not hide what the reply asks.
  const report = item.bodyStructure?.type === 'multipart/report';
  const status = report ? all.find((one) => one.type === 'message/delivery-status') : undefined;
  const bounce = status ? deliveryStatus(await read(client, uid, status.part)) : null;
  const original = bounce ? all.find((one) => one.type === 'message/rfc822' || one.type === 'text/rfc822-headers') : undefined;
  const headers = item.headers?.toString('utf8') ?? '';
  const from = (item.envelope?.from?.[0]?.address ?? '').toLowerCase();
  const messageId = item.envelope?.messageId ?? `<${validity}-${uid}@mailbox.invalid>`;
  const own = from === mailbox.address && ids(messageId).length > 0;
  return {
    uid, messageId, from, subject: item.envelope?.subject ?? '', text,
    refs: own ? ids(messageId) : ids(`${headers}\n${original ? await read(client, uid, original.part) : ''}`),
    own, autoSubmitted: /^auto-submitted:\s*(?!no\b)\S/im.test(headers), bounce,
    // A report names its recipient in text that anyone can write: only the thread reference can vouch for it.
    authenticated: !bounce && authenticatedBy(headers, mailbox.authservId, from),
  };
}

/**
 * R-46: the verdict of the operator's own receiving server (RFC 8601). Only the topmost header counts, which that server
 * adds; a sender can write others below it. Comments and quoted values are dropped before it is read.
 */
export function authenticatedBy(headers: string, authservId: string | undefined, from: string): boolean {
  if (!authservId) return false;
  const value = /^authentication-results:(.*)$/im.exec(headers.replace(/\r?\n(?=[ \t])/g, ''))?.[1];
  if (value === undefined) return false;
  let plain = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === '\\') i++;
    else if (quoted) quoted = c !== '"';
    else if (c === '"' && !depth) quoted = true;
    else if (c === '(') depth++;
    else if (c === ')' && depth) depth--;
    else if (!depth) plain += c;
  }
  const [server = '', ...results] = plain.toLowerCase().split(';');
  if (server.trim().split(/\s+/)[0] !== authservId.toLowerCase()) return false;
  const domain = from.slice(from.lastIndexOf('@') + 1).toLowerCase();
  return results.some((result) => /^\s*dmarc=pass(\s|$)/.test(result) && /\sheader\.from=([^\s]+)/.exec(result)?.[1] === domain);
}

interface Mailbox {
  /** Its own address: a copy of what it sent carries it. */
  address: string;
  authservId?: string;
}

/** Everything newer than the cursor. `connection` opens a new client; it must already refuse what it may not reach. */
async function fetchMail(connection: () => Promise<ImapFlow>, mailbox: Mailbox, cursor: InboxCursor | null) {
  let client: ImapFlow | undefined;
  const open = async () => {
    const next = await connection();
    next.on('error', () => {});
    await next.connect();
    client = next;
    return next.mailboxOpen('INBOX', { readOnly: true });
  };
  try {
    const box = await open();
    const validity = String(box.uidValidity);
    // A server that was emptied may keep its validity value and number from the start again (R-48).
    const after = cursor?.validity === validity && cursor.uid < box.uidNext ? cursor.uid : 0;
    if (!box.exists) return { validity, mails: [] };
    // "n:*" also answers with the last message when nothing is newer.
    const newer = (await client!.fetchAll(`${after + 1}:*`, { uid: true }, { uid: true })).map((one) => one.uid).filter((uid) => uid > after);
    const mails: InboundMail[] = [];
    for (const uid of newer.sort((a, b) => a - b).slice(0, MAX_MAILS)) {
      let mail: InboundMail | null = null;
      // A second try on a new connection, then without the body: it still stops the sequence and holds the address.
      for (const body of [true, true, false]) {
        try {
          mail = await inbound(client!, validity, uid, body, mailbox);
          break;
        } catch (error) {
          if (!body) throw error;
          client!.close();
          await open();
        }
      }
      if (mail) mails.push(mail);
    }
    return { validity, mails };
  } finally {
    await client?.logout().catch(() => client?.close());
  }
}

/** An answer from the server, or no connection at all, means it took nothing. Anything else is unknown. */
function failedSend(error: unknown): DeliveryResult {
  const { responseCode, command } = error as { responseCode?: number; command?: string };
  return responseCode || command === 'CONN' ? 'rejected' : 'timeout';
}

export interface SecureEndpoint { host: string; port: number; tls: 'starttls' | 'implicit' }
export interface CampaignMailConfig {
  /** Public addresses may be reached. Off: loopback and private only. */
  external: boolean;
  smtp: SecureEndpoint; imap: SecureEndpoint;
  user: string; password: string; from: string; authservId?: string; ca?: string;
}

export function campaignMailConfig(env: Record<string, string | undefined>): CampaignMailConfig | undefined {
  if (env.CAMPAIGN_MAIL_ENABLED !== 'true') return undefined;
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required when CAMPAIGN_MAIL_ENABLED is true`);
    return value;
  };
  const endpoint = (kind: 'SMTP' | 'IMAP', fallback: number, implicit: number): SecureEndpoint => {
    const port = Number(env[`CAMPAIGN_${kind}_PORT`] || fallback);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CAMPAIGN_${kind}_PORT must be a port number`);
    const tls = env[`CAMPAIGN_${kind}_TLS`] || (port === implicit ? 'implicit' : 'starttls');
    if (tls !== 'starttls' && tls !== 'implicit') throw new Error(`CAMPAIGN_${kind}_TLS must be starttls or implicit`);
    return { host: required(`CAMPAIGN_${kind}_HOST`), port, tls };
  };
  const from = required('CAMPAIGN_MAIL_FROM').toLowerCase();
  if (!/^[^\s<>@,]+@[^\s<>@,]+$/.test(from)) throw new Error('CAMPAIGN_MAIL_FROM must be one plain address');
  return {
    external: env.MAILBOX_EXTERNAL_ENABLED === 'true', smtp: endpoint('SMTP', 587, 465), imap: endpoint('IMAP', 993, 993),
    user: required('CAMPAIGN_MAIL_USER'), password: required('CAMPAIGN_MAIL_PASSWORD'), from,
    ...(env.CAMPAIGN_MAIL_AUTHSERV_ID ? { authservId: env.CAMPAIGN_MAIL_AUTHSERV_ID } : {}),
    ...(env.CAMPAIGN_MAIL_CA_FILE ? { ca: readFileSync(env.CAMPAIGN_MAIL_CA_FILE, 'utf8') } : {}),
  };
}

export type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;

/** The name in `Name <address>`, or the whole value when it carries no address. */
export function senderName(from: string): string {
  const at = from.indexOf('<');
  return at < 0 ? from : from.slice(0, at).trimEnd();
}

/** The operator's campaign mailbox, over TLS with a verified certificate or not at all. */
export function secureServer(config: CampaignMailConfig, resolve: Resolve = (host) => lookup(host, { all: true, verbatim: true })): Transport {
  const allowed = config.external ? ['loopback', 'private', 'public'] : ['loopback', 'private'];
  /** The address is checked and then used; the name is what the certificate must show. */
  const address = async (host: string) => {
    const found = await resolve(host);
    if (!found.length || !found.every((one) => allowed.includes(classifyAddress(one.address)))) throw new Error('The mail server’s address is not allowed');
    // One address is used; IPv4 first, since a host often has an IPv6 address that cannot be reached.
    return (found.find((one) => one.family === 4) ?? found[0]!).address;
  };
  const tls = (servername: string) => ({ servername, minVersion: 'TLSv1.2' as const, rejectUnauthorized: true, ...(config.ca ? { ca: config.ca } : {}) });
  return {
    name: `${config.user}@${config.imap.host}:${config.imap.port}`,
    async send(message) {
      const { host, port, tls: mode } = config.smtp;
      const transport = createTransport({
        host: await address(host), port, secure: mode === 'implicit', requireTLS: true, name: config.from.slice(config.from.indexOf('@') + 1),
        auth: { user: config.user, pass: config.password }, tls: tls(host),
        connectionTimeout: SYSTEM_WAIT_MS, greetingTimeout: SYSTEM_WAIT_MS, socketTimeout: SYSTEM_WAIT_MS, disableFileAccess: true, disableUrlAccess: true,
      });
      try {
        const { 'Message-ID': messageId, ...headers } = message.headers;
        const sent = await transport.sendMail({
          // The mailbox's own address: it may send as no other.
          from: { name: senderName(message.from), address: config.from }, to: message.to,
          subject: message.subject, text: message.body, messageId, headers,
          envelope: { from: config.from, to: [message.to, config.from] },
        });
        return sent.rejected.some((one) => String(one).includes(message.to)) ? 'rejected' : 'accepted';
      } catch (error) {
        return failedSend(error);
      } finally {
        transport.close();
      }
    },
    async fetch(cursor) {
      const { host, port, tls: mode } = config.imap;
      const ip = await address(host);
      return fetchMail(async () => new ImapFlow({
        host: ip, port, servername: host, secure: mode === 'implicit', ...(mode === 'starttls' ? { doSTARTTLS: true } : {}), tls: tls(host), logger: false,
        auth: { user: config.user, pass: config.password }, connectionTimeout: SYSTEM_WAIT_MS, greetingTimeout: SYSTEM_WAIT_MS, socketTimeout: SYSTEM_WAIT_MS,
      }), { address: config.from, authservId: config.authservId }, cursor);
    },
  };
}

export function testServer(server: MailServer): Transport {
  return {
    name: `${server.user}@${server.host}:${server.imapPort}`,
    async send(message) {
      const host = await localAddress(server.host);
      const transport = createTransport({
        host, port: server.smtpPort, secure: false, ignoreTLS: true, name: 'example.test', auth: { user: server.user, pass: server.password },
        connectionTimeout: WAIT_MS, greetingTimeout: WAIT_MS, socketTimeout: WAIT_MS, disableFileAccess: true, disableUrlAccess: true,
      });
      try {
        const { 'Message-ID': messageId, ...headers } = message.headers;
        const sent = await transport.sendMail({
          from: message.from, to: message.to, subject: message.subject, text: message.body, messageId, headers,
          // The copy to ourselves is the evidence for reconciliation: it arrives only if the server accepted the message.
          envelope: { from: DEMO_SENDER.email, to: [message.to, DEMO_SENDER.email] },
        });
        return sent.rejected.some((address) => String(address).includes(message.to)) ? 'rejected' : 'accepted';
      } catch (error) {
        return failedSend(error);
      } finally {
        transport.close();
      }
    },
    async fetch(cursor) {
      const host = await localAddress(server.host);
      return fetchMail(async () => new ImapFlow({
        host, port: server.imapPort, secure: false, doSTARTTLS: false, logger: false,
        auth: { user: server.user, pass: server.password }, connectionTimeout: WAIT_MS, greetingTimeout: WAIT_MS, socketTimeout: WAIT_MS,
      }), { address: DEMO_SENDER.email }, cursor);
    },
  };
}
