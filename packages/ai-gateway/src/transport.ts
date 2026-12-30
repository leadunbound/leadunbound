import { lookup } from 'node:dns/promises';
import http, { type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { classifyAddress } from './addresses.js';
import { isIssued, type Destination, type Location, type ProviderKind } from './destinations.js';
import { GatewayError } from './errors.js';

export const MAX_RESPONSE_BYTES = 1_048_576;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_TIMEOUT_MS = 300_000;

const METHODS: ReadonlySet<string> = new Set(['GET', 'POST']);
const JSON_ESCAPE = /\\(?:u([0-9a-fA-F]{4})|(["\\/]))/g;
const CLOUD_MODEL = /[:-]cloud$/i;
const PATH = /^\/(?!\/)[A-Za-z0-9._~\-/]*$/;

export type Resolver = (hostname: string) => Promise<ReadonlyArray<{ address: string; family: number }>>;

export interface TransportOptions {
  destination: Destination;
  localOnly: boolean;
  apiKey?: string;
  timeoutMs?: number;
  resolve?: Resolver;
}

export interface ProviderRequest {
  method: 'GET' | 'POST';
  path: string;
  body?: Readonly<Record<string, unknown>>;
}

export interface ProviderResponse {
  status: number;
  body: string;
  requestId: string | null;
}

export interface ProviderTransport {
  send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse>;
}

const systemResolver: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

export function authHeaders(kind: ProviderKind, apiKey: string | undefined): Record<string, string> {
  if (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(apiKey))) throw new GatewayError('not_configured');
  if (kind === 'ollama') {
    if (apiKey !== undefined) throw new GatewayError('not_configured');
    return {};
  }
  if (apiKey === undefined) {
    if (kind === 'openai_compatible') return {};
    throw new GatewayError('not_configured');
  }
  if (kind === 'anthropic') return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  return { authorization: `Bearer ${apiKey}` };
}

const familyName = (address: string) => (isIP(address) === 4 ? 'ipv4' : 'ipv6');

function addressList(addresses: readonly string[]): BlockList {
  const list = new BlockList();
  for (const address of addresses) list.addAddress(address, familyName(address));
  return list;
}

async function allowedAddress(hostname: string, location: Location, declared: BlockList | null, resolve: Resolver) {
  const literal = isIP(hostname);
  const found = literal
    ? [{ address: hostname, family: literal }]
    : (await resolve(hostname)).map(({ address }) => ({ address, family: isIP(address) }));
  const permitted = location === 'local' ? ['loopback', 'private'] : ['public'];
  const approved = (address: string) =>
    permitted.includes(classifyAddress(address)) && (declared === null || declared.check(address, familyName(address)));
  if (!found.length || !found.every(({ address }) => approved(address))) {
    throw new GatewayError('blocked_destination');
  }
  return found[0]!;
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new GatewayError('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function readBody(response: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        reject(new GatewayError('invalid_response'));
        response.destroy();
        return;
      }
      chunks.push(chunk);
    });
    response.on('error', reject);
    response.on('close', () => {
      if (!response.complete) reject(new GatewayError('unreachable'));
    });
    response.on('end', () => {
      try {
        resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        reject(new GatewayError('invalid_response'));
      }
    });
  });
}

/** Shorter keys would match their encodings by chance. No real key is this short. */
const MIN_ENCODED_KEY = 8;

/** The base64 characters that hold only the key, wherever in a longer encoded run it starts. */
function base64Forms(key: string): string[] {
  return [0, 1, 2].map((offset) =>
    Buffer.concat([Buffer.alloc(offset), Buffer.from(key)]).toString('base64')
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + Buffer.byteLength(key)) * 8) / 6)));
}

/**
 * R-36: whether the key comes back, plain or in one layer of a common encoding (JSON escapes, percent encoding,
 * character references, base64, hexadecimal). A response that hides it some other way is not detected.
 */
function repeats(body: string, apiKey: string): boolean {
  const character = (point: number, whole: string) => (point <= 0x10ffff ? String.fromCodePoint(point) : whole);
  const unescaped = body.replace(JSON_ESCAPE, (_match, hex: string | undefined, escaped: string) =>
    hex === undefined ? escaped : String.fromCharCode(Number.parseInt(hex, 16)),
  );
  const decoded = unescaped
    .replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (whole, hex: string | undefined, decimal: string) =>
      character(hex === undefined ? Number(decimal) : Number.parseInt(hex, 16), whole));
  if ([body, unescaped, decoded].some((text) => text.includes(apiKey))) return true;
  if (apiKey.length < MIN_ENCODED_KEY) return false;
  const standard = unescaped.replaceAll('-', '+').replaceAll('_', '/');
  return base64Forms(apiKey).some((form) => standard.includes(form)) ||
    unescaped.toLowerCase().includes(Buffer.from(apiKey).toString('hex'));
}

function mayLeaveTheMachine(serialized: string): boolean {
  const body: unknown = JSON.parse(serialized);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return true;
  return Object.entries(body).some(
    ([name, value]) => name.toLowerCase() === 'model' && (name !== 'model' || typeof value !== 'string' || CLOUD_MODEL.test(value.trim())),
  );
}

function requestId(response: IncomingMessage, apiKey: string | undefined): string | null {
  const value = response.headers['x-request-id'] ?? response.headers['request-id'];
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) return null;
  return apiKey !== undefined && repeats(value, apiKey) ? null : value;
}

export function createTransport(options: TransportOptions): ProviderTransport {
  const { destination, localOnly, apiKey, resolve = systemResolver } = options;
  if (!isIssued(destination)) throw new GatewayError('not_configured');
  if (localOnly !== false && destination.location !== 'local') throw new GatewayError('blocked_destination');
  const auth = authHeaders(destination.kind, apiKey);
  const requested = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(requested) || requested < 1) throw new GatewayError('not_configured');
  const timeoutMs = Math.min(requested, MAX_TIMEOUT_MS);
  const base = new URL(destination.baseUrl);
  const hostname = base.hostname.replace(/^\[|\]$/g, '');
  const prefix = base.pathname.replace(/\/+$/, '');
  const declared = destination.addresses ? addressList(destination.addresses) : null;
  if (apiKey !== undefined && base.protocol !== 'https:' && classifyAddress(hostname) !== 'loopback') {
    throw new GatewayError('not_configured');
  }

  async function exchange(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const { method, path, body } = request;
    if (!METHODS.has(method) || !PATH.test(path) || path.split('/').some((part) => part === '.' || part === '..')) {
      throw new GatewayError('blocked_destination');
    }
    const serialized: string | undefined = body === undefined ? undefined : JSON.stringify(body);
    if (body !== undefined && (serialized === undefined || (localOnly !== false && mayLeaveTheMachine(serialized)))) {
      throw new GatewayError('blocked_destination');
    }
    const payload = serialized === undefined ? undefined : Buffer.from(serialized);
    signal.throwIfAborted();
    const target = await unlessAborted(allowedAddress(hostname, destination.location, declared, resolve), signal);
    const headers: OutgoingHttpHeaders = {
      host: base.host,
      accept: 'application/json',
      'accept-encoding': 'identity',
      ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
    };
    const client = base.protocol === 'https:' ? https : http;
    return new Promise((done, fail) => {
      const outgoing = client.request(
        {
          host: target.address,
          family: target.family,
          port: base.port || (base.protocol === 'https:' ? 443 : 80),
          method,
          path: prefix + path,
          headers,
          agent: false,
          signal,
          ...(base.protocol === 'https:' ? { rejectUnauthorized: true, ...(isIP(hostname) ? {} : { servername: hostname }) } : {}),
        },
        (response) => {
          try {
            receive(response);
          } catch {
            fail(new GatewayError('invalid_response'));
            response.destroy();
          }
        },
      );
      function receive(response: IncomingMessage): void {
          const status = response.statusCode ?? 0;
          const encoding = response.headers['content-encoding'];
          const transfer = response.headers['transfer-encoding'];
          const encoded = (encoding && encoding !== 'identity') || (transfer && transfer.toLowerCase() !== 'chunked');
          const refused = status >= 300 && status < 400 ? 'blocked_destination' : encoded ? 'invalid_response' : null;
          if (refused) {
            fail(new GatewayError(refused));
            response.destroy();
            return;
          }
          readBody(response)
            .then((text) => {
              if (apiKey !== undefined && repeats(text, apiKey)) return fail(new GatewayError('invalid_response'));
              done({ status, body: text, requestId: requestId(response, apiKey) });
            })
            .catch(fail);
      }
      outgoing.on('upgrade', (_response, socket) => {
        socket.destroy();
        fail(new GatewayError('invalid_response'));
      });
      outgoing.on('error', fail);
      for (const [name, value] of Object.entries(auth)) outgoing.setHeader(name, value);
      outgoing.end(payload);
    });
  }

  return Object.freeze({
    async send(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderResponse> {
      const deadline = AbortSignal.timeout(timeoutMs);
      try {
        return await exchange(request, signal ? AbortSignal.any([signal, deadline]) : deadline);
      } catch (error) {
        if (signal?.aborted) throw new GatewayError('cancelled');
        if (deadline.aborted) throw new GatewayError('timeout');
        if (error instanceof GatewayError) throw error;
        throw new GatewayError('unreachable');
      }
    },
  });
}
