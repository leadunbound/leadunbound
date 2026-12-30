import { parseEndpoints, resolveDestination, type Destination, type Endpoints, type ProviderKind } from '@osp/ai-gateway';

export const ENDPOINTS = Symbol('ai-endpoints');

/** Where a provider would send, or null if it names no usable destination. The API never connects. */
export function destinationOf(provider: { kind: string; endpointName: string | null }, endpoints: Endpoints): Destination | null {
  try {
    return resolveDestination(provider.kind as ProviderKind, provider.endpointName, endpoints);
  } catch {
    return null;
  }
}

export { parseEndpoints, type Endpoints };
