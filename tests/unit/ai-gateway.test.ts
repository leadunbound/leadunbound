import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyAddress } from '../../packages/ai-gateway/src/addresses.js';
import { PROVIDER_KINDS, parseEndpoints, resolveDestination, type Destination } from '../../packages/ai-gateway/src/destinations.js';
import { GatewayError } from '../../packages/ai-gateway/src/errors.js';
import { MAX_RESPONSE_BYTES, authHeaders, createTransport, type Resolver, type TransportOptions } from '../../packages/ai-gateway/src/transport.js';

const KEY = 'sk-synthetic-gateway-000000';
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => {
    server.closeAllConnections();
    server.close(done);
  })));
});

async function listen(server: Server, host = '127.0.0.1', port = 0): Promise<number> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(port, host, done));
  return (server.address() as AddressInfo).port;
}

async function fake(handler: RequestListener = (_request, response) => response.end('{"ok":true}'), host?: string, onPort?: number) {
  const seen: IncomingMessage[] = [];
  const port = await listen(createServer((request, response) => {
    seen.push(request);
    handler(request, response);
  }), host, onPort);
  return { port, seen };
}

function endpoint(url: string, location: 'local' | 'remote' = 'local', kind: 'ollama' | 'openai_compatible' = 'openai_compatible', addresses?: string[]): Destination {
  const named = location === 'local' && url.startsWith('http://') && !/^http:\/\/(\[|[0-9]|0x)/.test(url);
  return resolveDestination(kind, 'x', parseEndpoints(JSON.stringify({ endpoints: { x: { kind, url, location, addresses: addresses ?? (named ? ['127.0.0.1'] : undefined) } } })));
}

const answers = (...addresses: string[]): Resolver => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
const post = { method: 'POST', path: '/chat/completions', body: { model: 'synthetic-model' } } as const;
const get = { method: 'GET', path: '/models' } as const;
const local = (url: string, more: Partial<TransportOptions> = {}) => createTransport({ destination: endpoint(url), localOnly: true, ...more });
const code = async (work: () => unknown) => {
  try {
    await work();
  } catch (error) {
    expect(error).toBeInstanceOf(GatewayError);
    return (error as GatewayError).code;
  }
  return 'no error';
};

describe('address classes', () => {
  it.each([
    ['127.0.0.1', 'loopback'], ['127.255.255.254', 'loopback'], ['::1', 'loopback'],
    ['10.0.0.1', 'private'], ['172.16.0.1', 'private'], ['172.31.255.255', 'private'], ['192.168.1.1', 'private'], ['fd12:3456::1', 'private'],
    ['8.8.8.8', 'public'], ['172.32.0.1', 'public'], ['2606:4700::1111', 'public'],
    ['169.254.169.254', 'forbidden'], ['169.254.0.1', 'forbidden'], ['fe80::1', 'forbidden'], ['fe80::1%en0', 'forbidden'], ['fd00:ec2::254', 'forbidden'],
    ['fd20:ce::254', 'forbidden'], ['100.100.100.200', 'forbidden'], ['168.63.129.16', 'forbidden'], ['100.64.0.1', 'forbidden'],
    ['0.0.0.0', 'forbidden'], ['::', 'forbidden'], ['224.0.0.1', 'forbidden'], ['255.255.255.255', 'forbidden'], ['ff02::1', 'forbidden'],
    ['::ffff:127.0.0.1', 'forbidden'], ['::ffff:169.254.169.254', 'forbidden'], ['::ffff:8.8.8.8', 'forbidden'], ['::127.0.0.1', 'forbidden'],
    ['64:ff9b::a9fe:a9fe', 'forbidden'], ['2002:a9fe:a9fe::1', 'forbidden'], ['2001::1', 'forbidden'], ['fec0::1', 'forbidden'],
    ['localhost', 'forbidden'], ['', 'forbidden'],
    ['2001:2::1', 'forbidden'], ['2001:20::1', 'forbidden'], ['2001:1ff:ffff::1', 'forbidden'], ['2001:200::1', 'public'], ['3fff::1', 'forbidden'],
    ['3fff:fff:ffff::1', 'forbidden'], ['3fff:1000::1', 'public'], ['2620:4f:8000::1', 'forbidden'], ['192.31.196.1', 'forbidden'],
    ['192.52.193.1', 'forbidden'], ['192.175.48.1', 'forbidden'], ['5f00::1', 'forbidden'],
  ])('%s is %s', (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });
});

describe('destinations', () => {
  const none = parseEndpoints('{"endpoints":{}}');

  it('covers the six approved providers and fixes the vendor addresses', () => {
    expect([...PROVIDER_KINDS]).toEqual(['openai', 'anthropic', 'openrouter', 'xai', 'ollama', 'openai_compatible']);
    expect((['openai', 'anthropic', 'openrouter', 'xai'] as const).map((kind) => resolveDestination(kind, null, none))).toEqual([
      { kind: 'openai', location: 'remote', baseUrl: 'https://api.openai.com/v1' },
      { kind: 'anthropic', location: 'remote', baseUrl: 'https://api.anthropic.com/v1' },
      { kind: 'openrouter', location: 'remote', baseUrl: 'https://openrouter.ai/api/v1' },
      { kind: 'xai', location: 'remote', baseUrl: 'https://api.x.ai/v1' },
    ]);
  });

  it('takes Ollama and custom addresses only from the operator file, by name and kind', async () => {
    const endpoints = parseEndpoints('{"endpoints":{"studio":{"kind":"openai_compatible","url":"http://studio.test:1234/v1/","location":"local","addresses":["10.0.0.5"]}}}');
    expect(resolveDestination('openai_compatible', 'studio', endpoints).baseUrl).toBe('http://studio.test:1234/v1');
    for (const [kind, name] of [['openai_compatible', null], ['openai_compatible', 'other'], ['ollama', 'studio'], ['openai', 'studio']] as const) {
      expect(await code(() => resolveDestination(kind, name, endpoints)), `${kind} ${name}`).toBe('not_configured');
    }
  });

  it.each([
    'not json', '{}', '{"endpoints":{"a":{"kind":"openai","url":"https://a.test","location":"remote"}}}',
    '{"endpoints":{"A b":{"kind":"ollama","url":"http://a.test","location":"local"}}}',
    ...['ftp://a.test', 'file:///etc/passwd', 'http://user:pass@a.test', 'https://a.test/?x=1', 'https://a.test/#x', 'https://a.test?', 'a.test'].map(
      (url) => JSON.stringify({ endpoints: { a: { kind: 'ollama', url, location: 'local' } } }),
    ),
    '{"endpoints":{"a":{"kind":"openai_compatible","url":"http://a.test","location":"remote"}}}',
  ])('rejects the operator file %s', async (content) => {
    expect(await code(() => parseEndpoints(content))).toBe('not_configured');
  });

  it('refuses a destination it did not issue', async () => {
    const forged = { kind: 'openai_compatible', location: 'local', baseUrl: 'http://127.0.0.1:1' } as const;
    expect(await code(() => createTransport({ destination: forged, localOnly: true }))).toBe('not_configured');
  });
});

describe('authentication', () => {
  it('is added for each provider by the transport', () => {
    for (const kind of ['openai', 'openrouter', 'xai', 'openai_compatible'] as const) expect(authHeaders(kind, KEY)).toEqual({ authorization: `Bearer ${KEY}` });
    expect(authHeaders('anthropic', KEY)).toEqual({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
    expect(authHeaders('ollama', undefined)).toEqual({});
    expect(authHeaders('openai_compatible', undefined)).toEqual({});
  });

  it('refuses a missing, unexpected or unsafe key', async () => {
    for (const [kind, key] of [['openai', undefined], ['anthropic', undefined], ['openrouter', undefined], ['xai', undefined], ['ollama', KEY], ['openai', 'a\r\nx: 1'], ['openai', '']] as const) {
      expect(await code(() => authHeaders(kind, key)), `${kind} ${key}`).toBe('not_configured');
    }
  });

  it('sends the key to the configured endpoint and never returns it', async () => {
    const server = await fake((_request, response) => response.writeHead(401, { 'x-request-id': 'req_1' }).end('{"error":"no"}'));
    const transport = local(`http://127.0.0.1:${server.port}/v1`, { apiKey: KEY });
    expect(await transport.send(post)).toEqual({ status: 401, body: '{"error":"no"}', requestId: 'req_1' });
    expect(server.seen[0]!.url).toBe('/v1/chat/completions');
    expect(server.seen[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, host: `127.0.0.1:${server.port}`, 'accept-encoding': 'identity' });
    expect(JSON.stringify(transport)).toBe('{}');
  });

  it('rejects a response that repeats the key', async () => {
    const server = await fake((request, response) => response.end(JSON.stringify({ echo: request.headers.authorization })));
    expect(await code(() => local(`http://127.0.0.1:${server.port}`, { apiKey: KEY }).send(get))).toBe('invalid_response');
  });
});

describe('server-side request forgery', () => {
  const unused: Resolver = async () => {
    throw new Error('must not resolve');
  };

  it.each(['169.254.169.254', 'fd00:ec2::254', 'fe80::1', '100.100.100.200', '0.0.0.0', '8.8.8.8', '::ffff:10.0.0.1'])(
    'refuses a local endpoint that resolves to %s',
    async (address) => {
      expect(await code(() => local('https://model.test:11434', { resolve: answers(address) }).send(get))).toBe('blocked_destination');
    },
  );

  it.each(['127.0.0.1', '10.1.2.3', '192.168.0.10', '::1', 'fd12::1', '169.254.169.254', '::ffff:127.0.0.1'])(
    'refuses a remote endpoint that resolves to %s',
    async (address) => {
      const transport = createTransport({ destination: endpoint('https://model.test', 'remote'), localOnly: false, resolve: answers(address) });
      expect(await code(() => transport.send(get))).toBe('blocked_destination');
    },
  );

  it('refuses a name when any of its addresses is not permitted, or it has none', async () => {
    const server = await fake();
    for (const resolve of [answers('127.0.0.1', '169.254.169.254'), answers('127.0.0.1', '8.8.8.8'), answers()]) {
      expect(await code(() => local(`http://model.test:${server.port}`, { resolve }).send(get))).toBe('blocked_destination');
    }
    expect(server.seen).toHaveLength(0);
  });

  it('checks literal addresses, however they are written', async () => {
    for (const url of ['http://169.254.169.254', 'http://2852039166', 'http://0xa9.0xfe.0xa9.0xfe', 'http://[fd00:ec2::254]', 'http://[::ffff:169.254.169.254]', 'http://8.8.8.8']) {
      expect(await code(() => local(url, { resolve: unused }).send(get)), url).toBe('blocked_destination');
    }
  });

  it('connects to the address it checked, so a changed DNS answer cannot redirect it', async () => {
    const server = await fake();
    const resolve = vi.fn<Resolver>().mockImplementationOnce(answers('127.0.0.1')).mockImplementation(answers('169.254.169.254'));
    const transport = local(`http://rebind.invalid:${server.port}`, { resolve });
    expect((await transport.send(get)).status).toBe(200);
    expect(server.seen[0]!.headers.host).toBe(`rebind.invalid:${server.port}`);
    expect(await code(() => transport.send(get))).toBe('blocked_destination');
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(server.seen).toHaveLength(1);
  });

  it.each([301, 302, 303, 307, 308])('does not follow a %i redirect', async (status) => {
    const target = await fake();
    const server = await fake((_request, response) => response.writeHead(status, { location: `http://127.0.0.1:${target.port}/stolen` }).end());
    expect(await code(() => local(`http://127.0.0.1:${server.port}`, { apiKey: KEY }).send(post))).toBe('blocked_destination');
    expect(target.seen).toHaveLength(0);
  });

  it.each(['//evil.test/x', 'http://evil.test', '/../admin', '/a/./b', '/a?b=1', '/a#b', '/%2e%2e/x', '/a b', 'models', ''])(
    'refuses the path %s',
    async (path) => {
      const server = await fake();
      expect(await code(() => local(`http://127.0.0.1:${server.port}/v1`).send({ method: 'GET', path }))).toBe('blocked_destination');
      expect(server.seen).toHaveLength(0);
    },
  );
});

describe('local only (N22)', () => {
  it('fails a remote route before any name lookup or connection', async () => {
    const resolve = vi.fn<Resolver>();
    for (const destination of [...(['openai', 'anthropic', 'openrouter', 'xai'] as const).map((kind) => resolveDestination(kind, null, new Map())), endpoint('https://model.test', 'remote')]) {
      expect(await code(() => createTransport({ destination, localOnly: true, apiKey: KEY, resolve }))).toBe('blocked_destination');
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('is on unless it is explicitly off', async () => {
    const destination = resolveDestination('openai', null, new Map());
    expect(await code(() => createTransport({ destination, apiKey: KEY } as TransportOptions))).toBe('blocked_destination');
    expect(await code(() => createTransport({ destination, localOnly: false, apiKey: KEY }))).toBe('no error');
  });

  it.each(['gpt-oss:120b-cloud', 'qwen3.5:cloud', 'Model:CLOUD', ' deepseek:671b-cloud '])('refuses the Ollama cloud model %s before any connection', async (model) => {
    const server = await fake();
    const resolve = vi.fn<Resolver>(answers('127.0.0.1'));
    for (const kind of ['ollama', 'openai_compatible'] as const) {
      const transport = createTransport({ destination: endpoint(`http://model.test:${server.port}`, 'local', kind), localOnly: true, resolve });
      expect(await code(() => transport.send({ method: 'POST', path: '/api/chat', body: { model } }))).toBe('blocked_destination');
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(server.seen).toHaveLength(0);
  });

  it('allows a local model, and a cloud model only when local only is off', async () => {
    const server = await fake();
    const destination = endpoint(`http://127.0.0.1:${server.port}`, 'local', 'ollama');
    const send = (localOnly: boolean, model: string) => createTransport({ destination, localOnly }).send({ method: 'POST', path: '/api/chat', body: { model } });
    expect((await send(true, 'llama3.2:3b')).status).toBe(200);
    expect((await send(false, 'gpt-oss:120b-cloud')).status).toBe(200);
  });
});

describe('response and time limits', () => {
  const sized = (bytes: number, chunked: boolean) => (_request: IncomingMessage, response: ServerResponse) => {
    if (!chunked) response.setHeader('content-length', bytes);
    response.write('x'.repeat(bytes));
    response.end();
  };

  it.each([false, true])('accepts a response at the size limit and refuses one byte more (chunked: %s)', async (chunked) => {
    const exact = await fake(sized(MAX_RESPONSE_BYTES, chunked));
    expect((await local(`http://127.0.0.1:${exact.port}`).send(get)).body).toHaveLength(MAX_RESPONSE_BYTES);
    const over = await fake(sized(MAX_RESPONSE_BYTES + 1, chunked));
    expect(await code(() => local(`http://127.0.0.1:${over.port}`).send(get))).toBe('invalid_response');
  });

  it('refuses a compressed response, invalid text and a cut-off body', async () => {
    const compressed = await fake((_request, response) => response.writeHead(200, { 'content-encoding': 'gzip' }).end('x'));
    const binary = await fake((_request, response) => response.end(Buffer.from([0xff, 0xfe])));
    const cut = await fake((_request, response) => {
      response.writeHead(200, { 'content-length': 100 });
      response.write('partial', () => response.destroy());
    });
    expect(await code(() => local(`http://127.0.0.1:${compressed.port}`).send(get))).toBe('invalid_response');
    expect(await code(() => local(`http://127.0.0.1:${binary.port}`).send(get))).toBe('invalid_response');
    expect(await code(() => local(`http://127.0.0.1:${cut.port}`).send(get))).toBe('unreachable');
  });

  it('times out on a silent server, a trickling body and a silent resolver', async () => {
    const silent = await fake(() => {});
    const trickle = await fake((_request, response) => {
      const timer = setInterval(() => response.write('x'), 20);
      response.on('close', () => clearInterval(timer));
    });
    expect(await code(() => local(`http://127.0.0.1:${silent.port}`, { timeoutMs: 150 }).send(get))).toBe('timeout');
    expect(await code(() => local(`http://127.0.0.1:${trickle.port}`, { timeoutMs: 150 }).send(get))).toBe('timeout');
    expect(await code(() => local('http://model.test', { timeoutMs: 150, resolve: () => new Promise(() => {}) }).send(get))).toBe('timeout');
    expect(await code(() => local('http://model.test', { timeoutMs: 0 }))).toBe('not_configured');
  });

  it('cancels a running request and never starts a cancelled one', async () => {
    let closed = false;
    const server = await fake((request) => request.socket.on('close', () => (closed = true)));
    const transport = local(`http://127.0.0.1:${server.port}`);
    const running = new AbortController();
    const pending = code(() => transport.send(get, running.signal));
    await vi.waitFor(() => expect(server.seen).toHaveLength(1));
    running.abort();
    expect(await pending).toBe('cancelled');
    await vi.waitFor(() => expect(closed).toBe(true));
    expect(await code(() => transport.send(get, AbortSignal.abort()))).toBe('cancelled');
    expect(server.seen).toHaveLength(1);
  });
});

describe('connection failures', () => {
  it('reports only a code, never the address or key', async () => {
    const server = await fake();
    const port = server.port;
    await new Promise((done) => servers.pop()!.close(done));
    const error = await local(`http://127.0.0.1:${port}`, { apiKey: KEY }).send(get).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'unreachable', message: 'unreachable' });
    expect(Object.keys(error as object).sort()).toEqual(['code', 'name']);
    expect((error as Error).cause).toBeUndefined();
  });

  it('requires a certificate it can verify, even when verification is switched off globally', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'gateway-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=model.test', '-addext', 'subjectAltName=DNS:model.test',
        '-keyout', join(directory, 'k'), '-out', join(directory, 'c')], { stdio: 'ignore' });
      const seen = vi.fn();
      const port = await listen(createTlsServer({ key: readFileSync(join(directory, 'k')), cert: readFileSync(join(directory, 'c')) }, (_request, response) => {
        seen();
        response.end('{}');
      }) as unknown as Server);
      vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
      expect(await code(() => local(`https://model.test:${port}`, { apiKey: KEY, resolve: answers('127.0.0.1') }).send(get))).toBe('unreachable');
      expect(seen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('provider key protection', () => {
  const escaped = (text: string) => [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

  it.each(['abc', 'sk-1', 'a/b"c\\d', KEY])('refuses a response that repeats %s, plain or JSON-escaped', async (key) => {
    for (const body of [`{"echo":${JSON.stringify(key)}}`, `{"echo":"${escaped(key)}"}`, `data: ${key}`, JSON.stringify(key).replaceAll('/', '\\/')]) {
      const server = await fake((_request, response) => response.writeHead(400).end(body));
      expect(await code(() => local(`http://127.0.0.1:${server.port}`, { apiKey: key }).send(get)), body).toBe('invalid_response');
    }
  });

  // R-36: the encodings an echo is likely to arrive in.
  const bytes = (text: string) => Buffer.from(text, 'utf8');
  it.each<[string, (key: string) => string]>([
    ['base64', (key) => bytes(key).toString('base64')],
    ['base64 behind one byte', (key) => bytes(`x${key}y`).toString('base64')],
    ['base64 behind two bytes', (key) => bytes(`Bearer: ${key}`).toString('base64url')],
    ['base64url', (key) => bytes(`??>${key}`).toString('base64url')],
    ['hexadecimal', (key) => bytes(key).toString('hex')],
    ['upper hexadecimal', (key) => bytes(key).toString('hex').toUpperCase()],
    ['percent encoding', (key) => [...bytes(key)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')],
    ['character references', (key) => [...key].map((c, i) => (i % 2 ? `&#${c.charCodeAt(0)};` : `&#x${c.charCodeAt(0).toString(16)};`)).join('')],
  ])('refuses a response that repeats a key in %s', async (_, encode) => {
    const key = 'sk-DEMO/synthetic+key=0123456789~';
    const server = await fake((_request, response) => response.end(JSON.stringify({ echo: encode(key) })));
    expect(await code(() => local(`http://127.0.0.1:${server.port}`, { apiKey: key }).send(get))).toBe('invalid_response');
  });

  it('sends no key over unencrypted HTTP except to a loopback address', async () => {
    const resolve = vi.fn<Resolver>();
    for (const url of ['http://model.test', 'http://localhost:1234', 'http://10.0.0.5:8080', 'http://[fd12::1]']) {
      expect(await code(() => local(url, { apiKey: KEY, resolve })), url).toBe('not_configured');
    }
    for (const url of ['http://127.0.0.1:1', 'http://[::1]:1', 'https://model.test']) expect(await code(() => local(url, { apiKey: KEY })), url).toBe('no error');
    expect(await code(() => local('http://model.test', { resolve }))).toBe('no error');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a key that is not a string', async () => {
    for (const key of [null, 12345678, ['abc']]) {
      expect(await code(() => local('http://127.0.0.1:1', { apiKey: key as unknown as string }))).toBe('not_configured');
    }
  });
});

describe('request and response handling', () => {
  it('uses the method and path it validated, even if the caller changes them', async () => {
    const server = await fake();
    const request: { method: 'GET'; path: string } = { method: 'GET', path: '/models' };
    const resolve: Resolver = async () => {
      request.path = '/../admin';
      return [{ address: '127.0.0.1', family: 4 }];
    };
    await local(`http://model.test:${server.port}/v1`, { resolve }).send(request);
    expect(server.seen[0]!.url).toBe('/v1/models');
  });

  it('refuses a method other than GET and POST', async () => {
    const server = await fake();
    for (const method of ['CONNECT', 'DELETE', 'get']) {
      expect(await code(() => local(`http://127.0.0.1:${server.port}`).send({ method: method as 'GET', path: '/models' }))).toBe('blocked_destination');
    }
    expect(server.seen).toHaveLength(0);
  });

  it.each<Record<string, unknown>>([{ Model: 'gpt-oss:120b-cloud' }, { MODEL: 'llama3' }, { model: 'llama3', Model: 'x:cloud' }, { model: ['x:cloud'] }, { model: null }])(
    'refuses the ambiguous model selection %j under local only, before resolution',
    async (body) => {
      const resolve = vi.fn<Resolver>();
      expect(await code(() => local('http://model.test', { resolve }).send({ method: 'POST', path: '/api/chat', body }))).toBe('blocked_destination');
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('handles a lookup that fails after the caller has cancelled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const controller = new AbortController();
      const resolve: Resolver = () => {
        controller.abort();
        return Promise.resolve([]);
      };
      expect(await code(() => local('http://model.test', { resolve }).send(get, controller.signal))).toBe('cancelled');
      await new Promise((done) => setTimeout(done, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('refuses a transfer coding other than chunked', async () => {
    const server = await fake((_request, response) => response.writeHead(200, { 'transfer-encoding': 'gzip, chunked' }).end('x'));
    expect(await code(() => local(`http://127.0.0.1:${server.port}`).send(get))).toBe('invalid_response');
  });

  it('opens a new connection for every request', async () => {
    const server = await fake();
    const transport = local(`http://127.0.0.1:${server.port}`);
    await transport.send(get);
    await transport.send(get);
    expect(server.seen[0]!.socket).not.toBe(server.seen[1]!.socket);
  });
});

describe('in a separate process', () => {
  const gateway = pathToFileURL(join(process.cwd(), 'packages/ai-gateway/dist/index.js')).href;
  const script = `
    import { createTransport, parseEndpoints, resolveDestination } from ${JSON.stringify(gateway)};
    const destination = resolveDestination('openai_compatible', 'x', parseEndpoints(JSON.stringify({ endpoints: { x: { kind: 'openai_compatible', url: process.env.TARGET, location: 'local' } } })));
    const transport = createTransport({ destination, localOnly: true, apiKey: process.env.KEY, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
    console.log(await transport.send({ method: 'GET', path: '/models' }).then((r) => r.status, (e) => e.code));
  `;
  const run = (target: string, env: Record<string, string> = {}) =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TARGET: target, KEY, ...env } });

  it('does not write the key to Node diagnostic output', async () => {
    const server = await fake();
    const result = await run(`http://127.0.0.1:${server.port}`, { NODE_DEBUG: 'http,https,net,tls,stream', NODE_DEBUG_NATIVE: '' });
    expect(result.stdout.trim()).toBe('200');
    expect(server.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(result.stderr).toContain('HTTP');
    expect(result.stderr).not.toContain(KEY);
  });

  // Generates a key and starts three processes in turn: seconds on a busy host, so more than the default 5 s.
  it('accepts a trusted certificate only for the name or address it was issued to', { timeout: 30_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'gateway-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=model.test', '-addext', 'subjectAltName=DNS:model.test',
        '-keyout', join(directory, 'k'), '-out', join(directory, 'c')], { stdio: 'ignore' });
      const port = await listen(createTlsServer({ key: readFileSync(join(directory, 'k')), cert: readFileSync(join(directory, 'c')) }, (_request, response) => response.end('{}')) as unknown as Server);
      const trusted = { NODE_EXTRA_CA_CERTS: join(directory, 'c') };
      expect((await run(`https://model.test:${port}`, trusted)).stdout.trim()).toBe('200');
      expect((await run(`https://other.test:${port}`, trusted)).stdout.trim()).toBe('unreachable');
      expect((await run(`https://127.0.0.1:${port}`, trusted)).stdout.trim()).toBe('unreachable');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('approved addresses of named local HTTP endpoints', () => {
  const file = (entry: Record<string, unknown>) => () => parseEndpoints(JSON.stringify({ endpoints: { a: { kind: 'ollama', location: 'local', ...entry } } }));
  const named = (port: number, addresses: string[], kind: 'ollama' | 'openai_compatible', resolve: Resolver) =>
    createTransport({ destination: endpoint(`http://model.test:${port}`, 'local', kind, addresses), localOnly: true, resolve });
  const prompt = { method: 'POST', path: '/api/chat', body: { model: 'llama3', prompt: 'synthetic prompt' } } as const;

  it('requires loopback or private addresses for a name, and takes them nowhere else', async () => {
    for (const entry of [
      { url: 'http://model.test' },
      { url: 'http://localhost:11434' },
      { url: 'http://model.test', addresses: [] },
      ...['8.8.8.8', '169.254.169.254', '::ffff:10.0.0.1', 'model.test', '10.0.0.0/8', ''].map((address) => ({ url: 'http://model.test', addresses: ['10.0.0.5', address] })),
      { url: 'http://127.0.0.1:11434', addresses: ['127.0.0.1'] },
      { url: 'https://model.test', addresses: ['10.0.0.5'] },
      { url: 'https://model.test', location: 'remote', addresses: ['10.0.0.5'] },
    ]) {
      expect(await code(file(entry)), JSON.stringify(entry)).toBe('not_configured');
    }
    for (const entry of [{ url: 'http://model.test', addresses: ['10.0.0.5', '::1'] }, { url: 'http://[::1]:11434' }, { url: 'https://model.test' }]) {
      expect(await code(file(entry)), JSON.stringify(entry)).toBe('no error');
    }
  });

  it.each(['ollama', 'openai_compatible'] as const)('sends no prompt to an undeclared address after a DNS change (%s)', async (kind) => {
    const approved = await fake();
    const other = await fake(undefined, '127.0.0.2', approved.port);
    const resolve = vi.fn<Resolver>().mockImplementationOnce(answers('127.0.0.1')).mockImplementation(answers('127.0.0.2'));
    const transport = named(approved.port, ['127.0.0.1'], kind, resolve);
    expect((await transport.send(prompt)).status).toBe(200);
    expect(await code(() => transport.send(prompt))).toBe('blocked_destination');
    expect(approved.seen).toHaveLength(1);
    expect(other.seen).toHaveLength(0);
  });

  it('refuses every answer set that includes an undeclared address', async () => {
    const server = await fake();
    for (const resolve of [answers('10.0.0.6'), answers('192.168.0.1'), answers('::1'), answers('127.0.0.1', '10.0.0.6')]) {
      expect(await code(() => named(server.port, ['127.0.0.1', '10.0.0.5'], 'ollama', resolve).send(prompt))).toBe('blocked_destination');
    }
    expect(server.seen).toHaveLength(0);
  });

  it('compares addresses, not their spelling', async () => {
    const server = await fake(undefined, '::1');
    const transport = named(server.port, ['0:0:0:0:0:0:0:1'], 'ollama', answers('::1'));
    expect((await transport.send(prompt)).status).toBe(200);
  });
});

describe('local only and request bodies', () => {
  const circular: Record<string, unknown> = { model: 'llama3' };
  circular.self = circular;

  it.each<[string, unknown]>([
    ['a string', 'gpt-oss:120b-cloud'],
    ['an encoded object', '{"model":"gpt-oss:120b-cloud"}'],
    ['an array', [{ model: 'gpt-oss:120b-cloud' }]],
    ['a number', 1],
    ['a boolean', true],
    ['null', null],
    ['a function', () => 'x'],
    ['a value that serializes to a string', { toJSON: () => 'gpt-oss:120b-cloud' }],
    ['a value that serializes to a cloud model', { toJSON: () => ({ model: 'gpt-oss:120b-cloud' }) }],
  ])('refuses %s as a body before resolution', async (_name, body) => {
    const resolve = vi.fn<Resolver>();
    const transport = local('http://model.test', { resolve });
    expect(await code(() => transport.send({ method: 'POST', path: '/api/chat', body: body as Record<string, unknown> }))).toBe('blocked_destination');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('sends nothing for a body that cannot be serialized', async () => {
    const resolve = vi.fn<Resolver>();
    expect(await code(() => local('http://model.test', { resolve }).send({ method: 'POST', path: '/api/chat', body: circular }))).toBe('unreachable');
    expect(resolve).not.toHaveBeenCalled();
  });
});
