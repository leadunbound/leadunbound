/** P06: where signed events of a workspace are posted. The secret is shown once and kept sealed for the worker. */
import { randomBytes, type KeyObject } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type PrismaClient, type Tx } from '@osp/database';
import { sealCredential } from '@osp/shared/credential-envelope';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { CREDENTIAL_KEY } from './provider-service.js';
import { audit, withManager } from './tenant-actions.js';

const MAX_ENDPOINTS = 5;
/** The worker checks the address again when it connects; this refuses what could never be delivered. */
const input = z.strictObject({
  url: z.string().max(2048).refine((value) => {
    const url = URL.parse(value);
    if (!url) return false;
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash;
  }, 'An https address without a port, user name or fragment'),
});

@Injectable()
export class WebhookEndpointsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
    @Inject(CREDENTIAL_KEY) private readonly key: KeyObject | null,
  ) {}
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, workspace: string) => Promise<T>) {
    const workspace = uuid(workspaceId);
    return withManager(this.db, actor, workspace, 'credentials.manage', (tx) => fn(tx, workspace));
  }

  list(actor: Actor, workspaceId: string) {
    return this.locked(actor, workspaceId, async (tx, w) => {
      const items = await tx.$queryRaw`SELECT e.id,e.url,e.created_at AS "createdAt",
        (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id=e.id AND d.state='delivered') AS delivered,
        (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id=e.id AND d.state='queued') AS waiting,
        (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id=e.id AND d.state='failed') AS failed
        FROM webhook_endpoints e WHERE e.workspace_id=${w}::uuid ORDER BY e.created_at,e.id`;
      return { items, enabled: this.config.outboundWebhooks === true, available: this.key !== null };
    });
  }

  add(actor: Actor, workspaceId: string, body: unknown) {
    return this.locked(actor, workspaceId, async (tx, w) => {
      const { url } = parse(input, body);
      if (!this.key) throw new ApiError(409, 'webhooks_unavailable', 'This installation has no key to seal the signing secret with');
      const [count] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM webhook_endpoints WHERE workspace_id=${w}::uuid`;
      if (count!.n >= MAX_ENDPOINTS) throw new ApiError(409, 'limit_reached', `A workspace has at most ${MAX_ENDPOINTS} endpoints`);
      const id = crypto.randomUUID();
      const secret = randomBytes(32).toString('base64url');
      const sealed = sealCredential(this.key, { workspaceId: w, providerId: id, credentialId: id, version: 1 }, secret);
      await tx.$executeRaw`INSERT INTO webhook_endpoints(id,workspace_id,url,ciphertext,wrapped_key,key_id,algorithm,created_by_id)
        VALUES(${id}::uuid,${w}::uuid,${url},${sealed.ciphertext},${sealed.wrappedKey},${sealed.keyId},${sealed.algorithm},${actor.id})`;
      await audit(tx, w, actor.id, 'webhook.endpoint_added', 'webhook_endpoint', id);
      return { id, url, secret };
    });
  }

  remove(actor: Actor, workspaceId: string, endpointId: string) {
    return this.locked(actor, workspaceId, async (tx, w) => {
      const removed = await tx.$executeRaw`DELETE FROM webhook_endpoints WHERE workspace_id=${w}::uuid AND id=${uuid(endpointId)}::uuid`;
      if (!removed) throw notFound();
      await audit(tx, w, actor.id, 'webhook.endpoint_removed', 'webhook_endpoint', endpointId);
    });
  }
}
