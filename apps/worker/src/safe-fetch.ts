import { lookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { classifyAddress } from '@osp/ai-gateway';
import { FetchError } from './fetch-error.js';
import { robotsAllow } from './robots.js';

export { FetchError, type FetchErrorCode } from './fetch-error.js';

export const USER_AGENT = 'LeadUnbound';
export const MAX_DOCUMENT_BYTES = 2_097_152;
/** RFC 9309 asks for at least 500 KiB. */
export const MAX_ROBOTS_BYTES = 512_000;
export const MAX_REDIRECTS = 5;
export const FETCH_TIMEOUT_MS = 20_000;
const MAX_URL_LENGTH = 2048;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const CONTENT_TYPES = {
  page: new Set(['text/html', 'application/xhtml+xml', 'text/plain']),
  feed: new Set(['application/rss+xml', 'application/atom+xml', 'application/rdf+xml', 'application/xml', 'text/xml']),
  json: new Set(['application/json']),
};

export interface FetchOptions {
  kind: keyof typeof CONTENT_TYPES;
  /** A JSON body to POST. A redirect is then refused: the body goes only where it was addressed. */
  post?: string;
  signal?: AbortSignal;
  /** May only shorten the default. */
  timeoutMs?: number;
  resolve?: (hostname: string) => Promise<ReadonlyArray<{ address: string; family: number }>>;
  /** Test seam: where to connect for an address that has already passed the checks. */
  dial?: (address: string, port: number) => { address: string; port: number };
}

export interface FetchedDocument {
  url: string;
  contentType: string;
  /** Untrusted: never an instruction, and not sanitized for display. */
  text: string;
}

interface Exchange {
  url: URL;
  contentType: string;
  header: string;
  body: Buffer;
}

interface Target {
  /** The content types to read; any, if absent. */
  types?: ReadonlySet<string>;
  limit: number;
  post?: string;
}

function guardedUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new FetchError('blocked_url');
  }
  url.hash = '';
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  // Only the default ports: any other is more likely an internal service than a website.
  if (!web || url.username || url.password || url.port || url.href.length > MAX_URL_LENGTH) throw new FetchError('blocked_url');
  return url;
}

const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, '');

/** Every address of the name must be public; the connection then goes to the one that was checked. */
export async function publicAddress(url: URL, options: FetchOptions, signal: AbortSignal): Promise<string> {
  const hostname = bare(url.hostname);
  const resolve = options.resolve ?? ((name: string) => lookup(name, { all: true, verbatim: true }));
  const found = isIP(hostname) ? [{ address: hostname }] : await unlessAborted(resolve(hostname), signal);
  if (!found.length || !found.every(({ address }) => classifyAddress(address) === 'public')) throw new FetchError('blocked_address');
  return found[0]!.address;
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function readBody(response: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const tooLarge = () => {
      reject(new FetchError('too_large'));
      response.destroy();
    };
    if (Number(response.headers['content-length']) > limit) return tooLarge();
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return tooLarge();
      chunks.push(chunk);
    });
    response.on('error', reject);
    response.on('close', () => {
      if (!response.complete) reject(new FetchError('unreachable'));
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

/** One request. The body is read only for a 200 of an accepted type. */
async function request(url: URL, target: Target, options: FetchOptions, signal: AbortSignal) {
  signal.throwIfAborted();
  const address = await publicAddress(url, options, signal);
  const secure = url.protocol === 'https:';
  const port = secure ? 443 : 80;
  const connect = options.dial?.(address, port) ?? { address, port };
  const hostname = bare(url.hostname);
  return new Promise<{ status: number; location: string | undefined; contentType: string; header: string; body: Buffer | null }>((resolve, reject) => {
    const outgoing = (secure ? https : http).request(
      {
        host: connect.address,
        port: connect.port,
        method: target.post === undefined ? 'GET' : 'POST',
        path: url.pathname + url.search,
        headers: {
          host: url.host,
          'user-agent': USER_AGENT,
          accept: '*/*',
          'accept-encoding': 'identity',
          ...(target.post === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(target.post) }),
        },
        agent: false,
        signal,
        ...(secure ? { rejectUnauthorized: true, ...(isIP(hostname) ? {} : { servername: hostname }) } : {}),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const header = response.headers['content-type'] ?? '';
        const contentType = header.split(';', 1)[0]!.trim().toLowerCase();
        const answer = { status, location: response.headers.location, contentType, header };
        if (status !== 200) {
          resolve({ ...answer, body: null });
          response.destroy();
          return;
        }
        const encoding = response.headers['content-encoding'];
        if ((encoding && encoding !== 'identity') || (target.types && !target.types.has(contentType))) {
          reject(new FetchError('unsupported_content'));
          response.destroy();
          return;
        }
        readBody(response, target.limit).then((body) => resolve({ ...answer, body }), reject);
      },
    );
    outgoing.on('upgrade', (_response, socket) => {
      socket.destroy();
      reject(new FetchError('unreachable'));
    });
    outgoing.on('error', reject);
    outgoing.end(target.post);
  });
}

/** Follows redirects, putting every hop through the same checks. `permit` runs before each one. */
async function follow(start: URL, target: Target, options: FetchOptions, signal: AbortSignal, permit?: (url: URL) => Promise<void>): Promise<Exchange | { status: number }> {
  let url = start;
  for (let redirects = 0; ; redirects++) {
    await permit?.(url);
    const answer = await request(url, target, options, signal);
    if (answer.body) return { url, contentType: answer.contentType, header: answer.header, body: answer.body };
    if (target.post !== undefined || !REDIRECTS.has(answer.status) || answer.location === undefined) return { status: answer.status };
    if (redirects === MAX_REDIRECTS) throw new FetchError('too_many_redirects');
    url = guardedUrl(answer.location, url);
  }
}

/** RFC 9309: a site with no file (4xx) allows everything; one whose file cannot be read allows nothing. */
async function checkRobots(url: URL, options: FetchOptions, signal: AbortSignal): Promise<void> {
  let answer: Exchange | { status: number };
  try {
    answer = await follow(new URL('/robots.txt', url), { limit: MAX_ROBOTS_BYTES }, options, signal);
  } catch (error) {
    if (signal.aborted || (error instanceof FetchError && (error.code === 'blocked_address' || error.code === 'blocked_url'))) throw error;
    throw new FetchError('robots_unavailable');
  }
  if ('body' in answer) {
    if (!robotsAllow(answer.body.toString('utf8'), url.pathname + url.search)) throw new FetchError('robots_disallowed');
  } else if (answer.status < 400 || answer.status >= 500 || answer.status === 429) {
    throw new FetchError('robots_unavailable');
  }
}

/** A byte order mark, then the header, then what the document declares about itself, else UTF-8. */
function decode(body: Buffer, header: string): string {
  const mark = body[0] === 0xff && body[1] === 0xfe ? 'utf-16le' : body[0] === 0xfe && body[1] === 0xff ? 'utf-16be' : undefined;
  const start = body.subarray(0, 1024).toString('latin1');
  const label =
    mark ??
    /charset\s*=\s*"?([^\s";]+)/i.exec(header)?.[1] ??
    /<\?xml[^>]*?encoding\s*=\s*["']([^"']+)/.exec(start)?.[1] ??
    /<meta[^>]+?charset\s*=\s*["']?([^\s"'/>;]+)/i.exec(start)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(label, { fatal: true }).decode(body);
  } catch {
    throw new FetchError('unsupported_content');
  }
}

/**
 * Fetches an untrusted web page, feed or JSON answer: public addresses only, pinned, rechecked on every redirect, within
 * robots.txt, size and time limits. No credentials or cookies are sent. Callers own quotas and request rate.
 */
export async function safeFetch(value: string, options: FetchOptions): Promise<FetchedDocument> {
  const start = guardedUrl(value);
  const deadline = AbortSignal.timeout(Math.min(options.timeoutMs ?? FETCH_TIMEOUT_MS, FETCH_TIMEOUT_MS));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    const target = { types: CONTENT_TYPES[options.kind], limit: MAX_DOCUMENT_BYTES, post: options.post };
    const answer = await follow(start, target, options, signal, (url) => checkRobots(url, options, signal));
    if (!('body' in answer)) throw new FetchError('http_status');
    return { url: answer.url.href, contentType: answer.contentType, text: decode(answer.body, answer.header) };
  } catch (error) {
    if (options.signal?.aborted) throw new FetchError('cancelled');
    if (deadline.aborted) throw new FetchError('timeout');
    if (error instanceof FetchError) throw error;
    throw new FetchError('unreachable');
  }
}
