/**
 * SF-16: the signed first-party webhook and the management of its secrets. Intake reuses the signal and contact
 * paths of the API; it stores nothing until the signature, time and event id have passed.
 */
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { withContext, type PrismaClient, type Tx } from '@osp/database';
import { can } from '@osp/shared';
import type { ApiConfig } from './config.js';
import { collectionDay, identified, intakeContacts, newContact } from './contact-service.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { recordSignal, signalInput } from './signal-service.js';
import { audit, lockWorkspace, withManager } from './tenant-actions.js';
import { SIGNATURE_TOLERANCE_SECONDS, signatureMatches, webhookSecret } from './webhook-signature.js';
import { deletionPending, isBeingDeleted } from './deletion.js';

/** Without dots, so that the signed timestamp, event id and body cannot be divided another way. */
const EVENT_ID = /^[A-Za-z0-9_:-]{1,100}$/;
const TIMESTAMP = /^\d{1,12}$/;

/** One answer for every request that is not shown to be authentic: it says nothing about what exists. */
const refused = () => new ApiError(401, 'webhook_refused', 'The request was not accepted');

const event = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('signal.received'), signal: z.record(z.string(), z.unknown()) }),
  z.strictObject({ type: z.literal('contact.received'), contact: newContact }),
]);

function parseEvent(body: Buffer) {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new ApiError(422, 'validation_failed', 'Invalid fields: body');
  }
  return parse(event, value);
}

const sourceOf = (tx: Tx, workspaceId: string, id: string) =>
  tx.signalSource.findFirst({ where: { id, workspaceId, kind: 'webhook' }, select: { webhookVersion: true, webhookIssuedById: true } });

/** Not a Nest provider: the route is mounted by itself, outside the session and same-origin guards. */
export class WebhookIntake {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: ApiConfig,
  ) {}

  async receive(workspaceParam: string, sourceParam: string, headers: IncomingHttpHeaders, body: Buffer): Promise<void> {
    const key = this.config.webhookKey;
    const [timestamp, eventId, signature] = [headers['x-osp-timestamp'], headers['x-osp-event-id'], headers['x-osp-signature']].map((value) => (typeof value === 'string' ? value : ''));
    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!key || !z.uuid().safeParse(workspaceParam).success || !z.uuid().safeParse(sourceParam).success) throw refused();
    if (!TIMESTAMP.test(timestamp!) || !(age <= SIGNATURE_TOLERANCE_SECONDS) || !EVENT_ID.test(eventId!)) throw refused();
    const [workspaceId, sourceId] = [workspaceParam.toLowerCase(), sourceParam.toLowerCase()];

    /** The issuer of the secret the request was signed with. */
    const authenticate = async (tx: Tx): Promise<string> => {
      const source = await sourceOf(tx, workspaceId, sourceId);
      if (!source?.webhookIssuedById) throw refused();
      const secret = webhookSecret(key, workspaceId, sourceId, source.webhookVersion);
      if (!signatureMatches(secret, timestamp!, eventId!, body, signature!)) throw refused();
      return source.webhookIssuedById;
    };
    // Before any lock: an unauthenticated caller must not be able to hold up a workspace.
    await withContext(this.db, { workspaceId }, authenticate);

    await withContext(this.db, { workspaceId }, async (tx) => {
      await lockWorkspace(tx, workspaceId);
      // Again under the lock: the secret may have been rotated or revoked meanwhile.
      const issuer = await authenticate(tx);
      if (await isBeingDeleted(tx, workspaceId)) throw deletionPending();
      const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: issuer } }, select: { role: true } });
      // Authority lapses with the person who gave it, as for agents and invitations.
      if (!member || !can(member.role, 'workspace.update')) {
        throw new ApiError(403, 'permission_lost', 'The person who issued this secret may no longer do so. Issue a new one');
      }
      const eventHash = createHash('sha256').update(eventId!).digest('hex');
      if (await tx.webhookEvent.findUnique({ where: { sourceId_eventHash: { sourceId, eventHash } }, select: { sourceId: true } })) {
        throw new ApiError(409, 'event_already_received', 'This event was already accepted');
      }
      await this.store(tx, workspaceId, sourceId, issuer, parseEvent(body));
      // Only an accepted event keeps its id: anything thrown above rolls back.
      await tx.webhookEvent.create({ data: { workspaceId, sourceId, eventHash }, select: { sourceId: true } });
    });
  }

  private async store(tx: Tx, workspaceId: string, sourceId: string, issuer: string, received: z.infer<typeof event>): Promise<void> {
    if (received.type === 'signal.received') {
      // The source is the one the signature was checked for.
      if ('sourceId' in received.signal) throw new ApiError(422, 'validation_failed', 'Invalid fields: signal.sourceId');
      const input = parse(signalInput, { ...received.signal, sourceId });
      const outcome = await recordSignal(tx, workspaceId, input, 'webhook', issuer);
      if ('pastRetention' in outcome) throw new ApiError(409, 'past_retention', 'The event is older than the retention period for signals');
      return;
    }
    const { basis, collectedOn, ...contact } = received.contact;
    if (!identified(contact)) throw new ApiError(422, 'validation_failed', 'Invalid fields: email, firstName, lastName');
    if (contact.companyId && !(await tx.company.findFirst({ where: { workspaceId, id: contact.companyId }, select: { id: true } }))) {
      throw new ApiError(422, 'validation_failed', 'Invalid fields: companyId');
    }
    const collectedAt = await collectionDay(tx, workspaceId, collectedOn);
    // A blocked contact is answered like any other: nothing of it is stored.
    await intakeContacts(tx, this.config.suppressionKey, workspaceId, issuer, [{ origin: 'webhook', sourceId, basis, collectedAt, contact }]);
  }
}

@Injectable()
export class WebhookSecretsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  private async webhookSource(tx: Tx, workspaceId: string, id: string) {
    const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId, id } }, select: { kind: true } });
    if (!source) throw notFound();
    if (source.kind !== 'webhook') throw new ApiError(409, 'not_a_webhook_source', 'Only a webhook source has a secret');
  }

  /** A new secret for this source, returned this once. An earlier one stops working at once. */
  issue(actor: Actor, workspaceId: string, sourceId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return withManager(this.db, actor, workspace, 'workspace.update', async (tx) => {
      await this.webhookSource(tx, workspace, id);
      const key = this.config.webhookKey;
      if (!key) throw new ApiError(409, 'webhooks_unavailable', 'WEBHOOK_SIGNING_KEY is not configured');
      const { webhookVersion } = await tx.signalSource.update({
        where: { workspaceId_id: { workspaceId: workspace, id } },
        data: { webhookVersion: { increment: 1 }, webhookIssuedById: actor.id },
        select: { webhookVersion: true },
      });
      await audit(tx, workspace, actor.id, 'webhook.secret_issued', 'signal_source', id);
      return { secret: webhookSecret(key, workspace, id, webhookVersion), version: webhookVersion, path: `/api/v1/workspaces/${workspace}/webhooks/signals/${id}` };
    });
  }

  /** The version stays, so a later issue cannot bring a revoked secret back. */
  revoke(actor: Actor, workspaceId: string, sourceId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(sourceId);
    return withManager(this.db, actor, workspace, 'workspace.update', async (tx) => {
      await this.webhookSource(tx, workspace, id);
      await tx.signalSource.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { webhookIssuedById: null }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'webhook.secret_revoked', 'signal_source', id);
    });
  }
}
