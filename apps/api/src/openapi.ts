/**
 * P06: the API's description. The paths are read from the routes that are actually registered, so none can be missing
 * or invented; the request bodies are those of the P06 routes.
 */
import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { REPLY_LABELS } from '@osp/shared';
import { SessionGuard } from './http.js';

interface Layer { route?: { path: string | string[]; methods: Record<string, boolean> } }

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const object = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const BODIES: Record<string, unknown> = {
  'post /api/v1/workspaces/{id}/conversations/{conversation}/send': object({ subject: text(200), body: text(5000) }),
  'patch /api/v1/workspaces/{id}/conversations/{conversation}': object({ label: { type: 'string', enum: [...REPLY_LABELS] } }),
  'post /api/v1/workspaces/{id}/conversations/{conversation}/resolve': object({ action: { type: 'string', enum: ['suppress', 'release'] } }),
  'post /api/v1/workspaces/{id}/webhook-endpoints': object({ url: { type: 'string', format: 'uri', maxLength: 2048 } }),
};
/** Routes called without a session: by a recipient, or by the workspace's own system with a signature. */
const PUBLIC = /^\/api\/v1\/(unsubscribe|runner|setup|invitations\/preview|workspaces\/\{id\}\/webhooks\/)|^\/health/;
const ERROR = { description: 'Refused', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

export function describeApi(layers: readonly Layer[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { route } of layers) {
    if (!route) continue;
    for (const raw of [route.path].flat()) {
      if (!raw.startsWith('/api/v1') && !raw.startsWith('/health')) continue;
      const path = raw.replace(/:([A-Za-z]+)/g, '{$1}');
      for (const method of Object.keys(route.methods).filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m))) {
        const body = BODIES[`${method} ${path}`];
        (paths[path] ??= {})[method] = {
          security: PUBLIC.test(path) ? [] : [{ session: [] }],
          parameters: [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
          ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: body } } } } : {}),
          responses: { '2XX': { description: 'Success' }, '4XX': ERROR },
        };
      }
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'LeadUnbound API', version: 'v1',
      description: 'A change that is not a GET needs the Origin of the web application. Outgoing webhooks are signed: x-osp-signature is "v1=" and the hex HMAC-SHA-256, with the endpoint secret, of "timestamp.eventId.body".',
    },
    paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'better-auth.session_token' } },
      schemas: { Error: object({ error: object({ code: { type: 'string' }, message: { type: 'string' } }) }) },
    },
  };
}

@Controller('api/v1/openapi.json')
@UseGuards(SessionGuard)
export class OpenApiController {
  constructor(@Inject(HttpAdapterHost) private readonly host: HttpAdapterHost) {}

  @Get()
  document() {
    const server = this.host.httpAdapter.getInstance() as { router: { stack: Layer[] } };
    return describeApi(server.router.stack);
  }
}
