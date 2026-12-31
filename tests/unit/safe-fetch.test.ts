import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FetchError, MAX_DOCUMENT_BYTES, MAX_REDIRECTS, safeFetch, type FetchOptions } from '../../apps/worker/src/safe-fetch.js';

const PUBLIC = '93.184.216.34';
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => {
    server.closeAllConnections();
    server.close(done);
  })));
});

async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

type Route = string | ((response: ServerResponse) => void);
const html = (body: string | Buffer, type = 'text/html; charset=utf-8', headers: Record<string, string> = {}): Route => (response) => {
  response.writeHead(200, { 'content-type': type, ...headers });
  response.end(body);
};
const status = (code: number, headers: Record<string, string> = {}): Route => (response) => {
  response.writeHead(code, headers);
  response.end();
};
const to = (location: string) => status(302, { location });
const robots = (text: string) => html(text, 'text/plain');

/** A fake web. Routes are keyed by "host/path"; a missing robots.txt answers 404. Every address is public and is dialled to the local server. */
async function web(routes: Record<string, Route>) {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const dialled: { address: string; port: number }[] = [];
  // A Map, so that a requested address can only name a route given here and never an inherited property.
  const table = new Map(Object.entries(routes));
  const handler: RequestListener = (request, response) => {
    const url = `${request.headers.host}${request.url}`;
    seen.push({ url, headers: request.headers });
    const route = table.get(url);
    if (route === undefined) return void response.writeHead(404).end();
    if (typeof route === 'string') response.writeHead(200, { 'content-type': 'text/html' }).end(route);
    else if (typeof route === 'function') route(response);
  };
  const port = await listen(createServer(handler));
  const options = (more: Partial<FetchOptions> = {}): FetchOptions => ({
    kind: 'page',
    resolve: async () => [{ address: PUBLIC, family: 4 }],
    dial: (address, wanted) => {
      dialled.push({ address, port: wanted });
      return { address: '127.0.0.1', port };
    },
    ...more,
  });
  const get = (url: string, more: Partial<FetchOptions> = {}) => safeFetch(url, options(more));
  return { seen, dialled, get, urls: () => seen.map((entry) => entry.url) };
}

const code = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(FetchError);
    return (error as FetchError).code;
  }
  return 'no error';
};
const answers = (...addresses: string[]) => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('a permitted page', () => {
  it('is fetched from the validated address with no credentials', async () => {
    const site = await web({ 'company.test/news?page=2': '<h1>News</h1>' });
    await expect(site.get('http://company.test/news?page=2#top')).resolves.toEqual({ url: 'http://company.test/news?page=2', contentType: 'text/html', text: '<h1>News</h1>' });
    expect(site.urls()).toEqual(['company.test/robots.txt', 'company.test/news?page=2']);
    expect(site.dialled).toEqual([{ address: PUBLIC, port: 80 }, { address: PUBLIC, port: 80 }]);
    const { headers } = site.seen[1]!;
    expect(headers['user-agent']).toBe('LeadUnbound');
    expect(headers['accept-encoding']).toBe('identity');
    expect(headers.cookie ?? headers.authorization ?? headers.referer).toBeUndefined();
  });
});

describe('refused destinations', () => {
  it.each([
    'ftp://company.test/', 'file:///etc/passwd', 'data:text/html,x', 'gopher://company.test/', 'http://user:secret@company.test/',
    'http://company.test:6379/', 'https://company.test:8443/', 'company.test', '', `http://company.test/${'a'.repeat(3000)}`,
  ])('refuses the URL %s before any lookup', async (url) => {
    const site = await web({});
    const resolve = vi.fn(answers(PUBLIC));
    expect(await code(site.get(url, { resolve }))).toBe('blocked_url');
    expect(resolve).not.toHaveBeenCalled();
    expect(site.dialled).toEqual([]);
  });

  it.each([
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '2130706433', '0x7f.1',
    '[::1]', '[::]', '[::ffff:127.0.0.1]', '[fd00:ec2::254]', '[fe80::1]', '[64:ff9b::a9fe:a9fe]',
  ])('refuses the literal address %s', async (host) => {
    const site = await web({});
    expect(await code(site.get(`http://${host}/`))).toBe('blocked_address');
    expect(site.dialled).toEqual([]);
  });

  it.each([['127.0.0.1'], ['10.1.2.3'], ['::1'], ['fd12::1'], [PUBLIC, '192.168.0.1']])('refuses a name that resolves to %s', async (...addresses) => {
    const site = await web({});
    expect(await code(site.get('http://company.test/', { resolve: answers(...addresses) }))).toBe('blocked_address');
    expect(site.dialled).toEqual([]);
  });

  it('refuses a name that turns private after the first lookup', async () => {
    const site = await web({ 'company.test/': 'x' });
    let lookups = 0;
    const resolve = async () => [{ address: lookups++ ? '127.0.0.1' : PUBLIC, family: 4 }];
    expect(await code(site.get('http://company.test/', { resolve }))).toBe('blocked_address');
    expect(site.urls()).toEqual(['company.test/robots.txt']);
  });
});

describe('redirects', () => {
  it('checks the robots rules of every host it is sent to', async () => {
    const site = await web({ 'company.test/a': to('http://www.company.test/b'), 'www.company.test/b': 'there' });
    await expect(site.get('http://company.test/a')).resolves.toMatchObject({ url: 'http://www.company.test/b', text: 'there' });
    expect(site.urls()).toEqual(['company.test/robots.txt', 'company.test/a', 'www.company.test/robots.txt', 'www.company.test/b']);
  });

  it.each([
    ['a private address', 'http://169.254.169.254/latest/meta-data', 'blocked_address'],
    ['a private name', 'http://internal.test/', 'blocked_address'],
    ['another protocol', 'ftp://company.test/', 'blocked_url'],
    ['another port', 'http://company.test:8080/', 'blocked_url'],
  ])('refuses a redirect to %s', async (_name, location, expected) => {
    const site = await web({ 'company.test/a': to(location) });
    const resolve = async (host: string) => [{ address: host === 'internal.test' ? '10.0.0.5' : PUBLIC, family: 4 }];
    expect(await code(site.get('http://company.test/a', { resolve }))).toBe(expected);
    expect(site.urls()).toEqual(['company.test/robots.txt', 'company.test/a']);
  });

  it(`follows at most ${MAX_REDIRECTS}`, async () => {
    const chain = (length: number) => Object.fromEntries(Array.from({ length }, (_, i) => [`company.test/${i}`, to(`/${i + 1}`)]));
    const within = await web({ ...chain(MAX_REDIRECTS), [`company.test/${MAX_REDIRECTS}`]: 'end' });
    await expect(within.get('http://company.test/0')).resolves.toMatchObject({ text: 'end' });
    const beyond = await web(chain(MAX_REDIRECTS + 1));
    expect(await code(beyond.get('http://company.test/0'))).toBe('too_many_redirects');
  });

  it('accepts only 200 as an answer', async () => {
    for (const answer of [204, 206, 301, 401, 403, 404, 500]) {
      const site = await web({ 'company.test/': status(answer) });
      expect(await code(site.get('http://company.test/')), String(answer)).toBe('http_status');
    }
  });
});

describe('response limits', () => {
  it('refuses a declared or a streamed size over the limit', async () => {
    const big = Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 'a');
    const site = await web({
      'company.test/declared': html(big),
      'company.test/streamed': (response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.write(big.subarray(0, 10));
        response.end(big.subarray(10));
      },
      'company.test/exact': html(big.subarray(1)),
    });
    expect(await code(site.get('http://company.test/declared'))).toBe('too_large');
    expect(await code(site.get('http://company.test/streamed'))).toBe('too_large');
    await expect(site.get('http://company.test/exact')).resolves.toBeDefined();
  });

  it('stops at the time limit while resolving, waiting and receiving', async () => {
    const site = await web({
      'company.test/silent': () => {},
      'company.test/trickle': (response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.write('a');
      },
    });
    for (const path of ['silent', 'trickle']) expect(await code(site.get(`http://company.test/${path}`, { timeoutMs: 200 })), path).toBe('timeout');
    expect(await code(site.get('http://company.test/', { timeoutMs: 100, resolve: () => new Promise(() => {}) }))).toBe('timeout');
  });

  it('can be cancelled', async () => {
    const site = await web({ 'company.test/': () => {} });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(await code(site.get('http://company.test/', { signal: controller.signal }))).toBe('cancelled');
  });

  it('refuses a cut-off or compressed body', async () => {
    const site = await web({
      'company.test/cut': (response) => {
        response.writeHead(200, { 'content-type': 'text/html', 'content-length': '100' });
        response.write('short', () => response.destroy());
      },
      'company.test/gzip': html('x', 'text/html', { 'content-encoding': 'gzip' }),
    });
    expect(await code(site.get('http://company.test/cut'))).toBe('unreachable');
    expect(await code(site.get('http://company.test/gzip'))).toBe('unsupported_content');
  });

  it('accepts only the content types of what was asked for', async () => {
    const site = await web({ 'company.test/feed': html('<rss/>', 'application/rss+xml'), 'company.test/page': html('x'), 'company.test/file': html('x', 'application/octet-stream') });
    await expect(site.get('http://company.test/feed', { kind: 'feed' })).resolves.toMatchObject({ contentType: 'application/rss+xml' });
    expect(await code(site.get('http://company.test/feed'))).toBe('unsupported_content');
    expect(await code(site.get('http://company.test/page', { kind: 'feed' }))).toBe('unsupported_content');
    expect(await code(site.get('http://company.test/file'))).toBe('unsupported_content');
  });
});

describe('character sets', () => {
  const greek = Buffer.from([0xe1, 0xe2]); // αβ in windows-1253

  it('decodes what the header, the XML declaration, the page or a byte order mark declares', async () => {
    const site = await web({
      'company.test/header': html(greek, 'text/html; charset="windows-1253"'),
      'company.test/meta': html(Buffer.concat([Buffer.from('<meta charset="windows-1253">'), greek]), 'text/html'),
      'company.test/xml': html(Buffer.concat([Buffer.from('<?xml version="1.0" encoding="windows-1253"?><a>'), greek, Buffer.from('</a>')]), 'text/xml'),
      'company.test/bom': html(Buffer.from('\ufeffαβ', 'utf16le'), 'text/html'),
    });
    await expect(site.get('http://company.test/header')).resolves.toMatchObject({ text: 'αβ' });
    await expect(site.get('http://company.test/meta')).resolves.toMatchObject({ text: '<meta charset="windows-1253">αβ' });
    await expect(site.get('http://company.test/xml', { kind: 'feed' })).resolves.toMatchObject({ text: expect.stringContaining('<a>αβ</a>') });
    await expect(site.get('http://company.test/bom')).resolves.toMatchObject({ text: 'αβ' });
  });

  it('refuses bytes that do not match and unknown character sets', async () => {
    const site = await web({ 'company.test/bad': html(greek), 'company.test/unknown': html('x', 'text/html; charset=nonsense') });
    expect(await code(site.get('http://company.test/bad'))).toBe('unsupported_content');
    expect(await code(site.get('http://company.test/unknown'))).toBe('unsupported_content');
  });
});

describe('robots.txt', () => {
  const allowed = async (rules: string, path: string) => {
    const site = await web({ 'company.test/robots.txt': robots(rules), [`company.test${path}`]: 'x' });
    return (await code(site.get(`http://company.test${path}`))) === 'no error';
  };

  it.each([
    ['User-agent: *\nDisallow: /', '/', false],
    ['User-agent: *\nDisallow: /private', '/private/a', false],
    ['User-agent: *\nDisallow: /private', '/public', true],
    ['User-agent: *\nDisallow:', '/a', true],
    ['User-agent: *\nDisallow: /a\nAllow: /a/b', '/a/b/c', true],
    ['User-agent: *\nAllow: /a\nDisallow: /a', '/a', true],
    ['User-agent: *\nDisallow: /*.pdf$', '/x/y.pdf', false],
    ['User-agent: *\nDisallow: /*.pdf$', '/x/y.pdf.html', true],
    ['User-agent: *\nDisallow: /a*b', '/a/x/b/y', false],
    ['User-agent: *\nDisallow: /search?q=', '/search?q=1', false],
    ['User-agent: *\nDisallow: /caf%c3%a9', '/caf%C3%A9', false],
    ['User-agent: *\nDisallow: /café', '/caf%C3%A9', false],
    ['User-agent: *\nDisallow: /%7Ejo', '/~jo', false],
    ['User-agent: other\nUser-agent: OpenSalesPlatform # ours\nDisallow: /y', '/y', false],
    ['User-agent: other\nDisallow: /', '/y', true],
    ['\ufeffUser-agent: *\r\nCrawl-delay: 5\r\nDisallow: /y\r\n', '/y', false],
  ])('applies %j to %s', async (rules, path, expected) => {
    expect(await allowed(rules, path)).toBe(expected);
  });

  // The product was renamed from OpenSalesPlatform. A site is asked under both names and either refusal holds.
  it.each([
    ['User-agent: LeadUnbound\nDisallow: /y', '/y', false],
    ['User-agent: OpenSalesPlatform\nDisallow: /y', '/y', false],
    ['User-agent: opensalesplatform\nDisallow:\n\nUser-agent: leadunbound\nDisallow: /y', '/y', false],
    ['User-agent: leadunbound\nDisallow:\n\nUser-agent: opensalesplatform\nDisallow: /y', '/y', false],
    // A rule naming one identity does not lift the block that applies to the other.
    ['User-agent: *\nDisallow: /\n\nUser-agent: opensalesplatform\nDisallow: /x', '/y', false],
    ['User-agent: *\nDisallow: /\n\nUser-agent: leadunbound\nAllow: /', '/y', false],
    ['User-agent: *\nDisallow: /y\n\nUser-agent: LeadUnbound\nUser-agent: OpenSalesPlatform\nDisallow: /x', '/y', true],
    ['User-agent: *\nDisallow: /x\n\nUser-agent: LeadUnbound\nDisallow: /z', '/y', true],
  ])('takes the stricter answer of both names: %j to %s', async (rules, path, expected) => {
    expect(await allowed(rules, path)).toBe(expected);
  });

  it('does not request a disallowed page', async () => {
    const site = await web({ 'company.test/robots.txt': robots('User-agent: *\nDisallow: /') });
    expect(await code(site.get('http://company.test/a'))).toBe('robots_disallowed');
    expect(site.urls()).toEqual(['company.test/robots.txt']);
  });

  it('applies to the target of a redirect', async () => {
    const site = await web({ 'company.test/a': to('/b'), 'company.test/robots.txt': robots('User-agent: *\nDisallow: /b') });
    expect(await code(site.get('http://company.test/a'))).toBe('robots_disallowed');
    expect(site.urls()).not.toContain('company.test/b');
  });

  it('refuses the site when the rules cannot be read', async () => {
    const cases: Record<string, Route> = {
      'a server error': status(500), 'too many requests': status(429), 'an oversize file': robots('#'.repeat(512_001)),
      'a redirect loop': to('/robots.txt'), 'a cut connection': (response) => response.destroy(),
    };
    for (const [name, route] of Object.entries(cases)) {
      const site = await web({ 'company.test/robots.txt': route, 'company.test/': 'x' });
      expect(await code(site.get('http://company.test/')), name).toBe('robots_unavailable');
      expect(site.urls(), name).not.toContain('company.test/');
    }
  });

  it('allows a site that has none, and guards a redirected one', async () => {
    const none = await web({ 'company.test/robots.txt': status(403), 'company.test/': 'x' });
    await expect(none.get('http://company.test/')).resolves.toMatchObject({ text: 'x' });
    const inward = await web({ 'company.test/robots.txt': to('http://127.0.0.1/robots.txt') });
    expect(await code(inward.get('http://company.test/'))).toBe('blocked_address');
  });

  it('reads a group of very many agents and rules quickly', async () => {
    const file = `${'User-agent: x\n'.repeat(18_000)}${'Disallow: /n\n'.repeat(18_000)}`;
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(512_000);
    expect(await allowed(file, '/a')).toBe(true);
  }, 2_000);

  it('matches a pattern full of wildcards without backtracking', async () => {
    expect(await allowed(`User-agent: *\nDisallow: /${'*a'.repeat(5_000)}*b`, `/${'a'.repeat(2_000)}`)).toBe(true);
  }, 2_000);
});

describe('failures', () => {
  it('carry only a code', async () => {
    const site = await web({});
    const error = await site.get('http://company.test/?token=synthetic-secret').catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'http_status', message: 'http_status' });
    expect(Object.keys(error as object).sort()).toEqual(['code', 'name']);
  });

  it('require a certificate that can be verified', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fetch-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=company.test', '-addext', 'subjectAltName=DNS:company.test',
        '-keyout', join(directory, 'k'), '-out', join(directory, 'c')], { stdio: 'ignore' });
      const seen = vi.fn();
      const port = await listen(createTlsServer({ key: readFileSync(join(directory, 'k')), cert: readFileSync(join(directory, 'c')) }, (_request, response) => {
        seen();
        response.end();
      }) as unknown as Server);
      vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
      expect(await code(safeFetch('https://company.test/', { kind: 'page', resolve: answers(PUBLIC), dial: () => ({ address: '127.0.0.1', port }) }))).toBe('robots_unavailable');
      expect(seen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('a JSON request', () => {
  const json = (body: string): Route => html(body, 'application/json');

  it('posts the body after the same checks and reads a JSON answer', async () => {
    const site = await web({ 'api.company.test/search': json('{"ok":true}') });
    const result = await site.get('http://api.company.test/search', { kind: 'json', post: '{"q":"ü"}' });
    expect(result.text).toBe('{"ok":true}');
    expect(site.seen.map((entry) => entry.url)).toEqual(['api.company.test/robots.txt', 'api.company.test/search']);
    expect(site.seen[1]!.headers).toMatchObject({ 'content-type': 'application/json', 'content-length': String(Buffer.byteLength('{"q":"ü"}')) });
    expect(site.seen[0]!.headers['content-length']).toBeUndefined();
  });

  it('never follows a redirect, so the body goes nowhere else', async () => {
    const site = await web({ 'api.company.test/search': status(307, { location: 'http://other.test/search' }), 'other.test/search': json('{}') });
    expect(await code(site.get('http://api.company.test/search', { kind: 'json', post: '{}' }))).toBe('http_status');
    expect(site.urls()).not.toContain('other.test/search');
  });

  it('refuses another content type and a private address', async () => {
    const site = await web({ 'api.company.test/search': html('<html></html>') });
    expect(await code(site.get('http://api.company.test/search', { kind: 'json', post: '{}' }))).toBe('unsupported_content');
    expect(await code(site.get('http://api.company.test/search', { kind: 'json', post: '{}', resolve: answers('10.0.0.1') }))).toBe('blocked_address');
  });
});
