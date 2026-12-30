import { isIP } from 'node:net';
import { z } from 'zod';
import { classifyAddress } from './addresses.js';
import { GatewayError } from './errors.js';

export const PROVIDER_KINDS = Object.freeze(['openai', 'anthropic', 'openrouter', 'xai', 'ollama', 'openai_compatible'] as const);
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
export type Location = 'local' | 'remote';

export interface Destination {
  readonly kind: ProviderKind;
  readonly location: Location;
  readonly baseUrl: string;
  readonly addresses?: readonly string[];
}

export type Endpoints = ReadonlyMap<string, Destination>;

const VENDORS: Readonly<Partial<Record<ProviderKind, string>>> = Object.freeze({
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  xai: 'https://api.x.ai/v1',
});

const issued = new WeakSet<Destination>();

function issue(kind: ProviderKind, location: Location, baseUrl: string, addresses?: readonly string[]): Destination {
  const destination = Object.freeze({ kind, location, baseUrl, ...(addresses ? { addresses: Object.freeze([...addresses]) } : {}) });
  issued.add(destination);
  return destination;
}

export const isIssued = (destination: Destination): boolean => issued.has(destination);

const endpointFile = z.strictObject({
  endpoints: z.record(
    z.string().regex(/^[a-z0-9_-]{1,64}$/),
    z.strictObject({
      kind: z.enum(['ollama', 'openai_compatible']),
      url: z.string().max(2048),
      location: z.enum(['local', 'remote']),
      addresses: z.array(z.string()).min(1).optional(),
    }),
  ),
});

function baseUrl(value: string, location: Location): string {
  const url = new URL(value);
  const protocols = location === 'local' ? ['http:', 'https:'] : ['https:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash || value.includes('?') || value.includes('#')) {
    throw new GatewayError('not_configured');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function declaredFor(url: string, location: Location, addresses: string[] | undefined): string[] | undefined {
  const { protocol, hostname } = new URL(url);
  const required = location === 'local' && protocol === 'http:' && !isIP(hostname.replace(/^\[|\]$/g, ''));
  if (required !== (addresses !== undefined) || addresses?.some((address) => !['loopback', 'private'].includes(classifyAddress(address)))) {
    throw new GatewayError('not_configured');
  }
  return addresses;
}

export function parseEndpoints(content: string): Endpoints {
  try {
    const file = endpointFile.parse(JSON.parse(content));
    return new Map(
      Object.entries(file.endpoints).map(([name, entry]) => {
        const url = baseUrl(entry.url, entry.location);
        return [name, issue(entry.kind, entry.location, url, declaredFor(url, entry.location, entry.addresses))];
      }),
    );
  } catch {
    throw new GatewayError('not_configured');
  }
}

export function resolveDestination(kind: ProviderKind, endpointName: string | null, endpoints: Endpoints): Destination {
  const vendor = VENDORS[kind];
  if (vendor !== undefined) {
    if (endpointName !== null) throw new GatewayError('not_configured');
    return issue(kind, 'remote', vendor);
  }
  const endpoint = endpointName === null ? undefined : endpoints.get(endpointName);
  if (!endpoint || endpoint.kind !== kind) throw new GatewayError('not_configured');
  return endpoint;
}
