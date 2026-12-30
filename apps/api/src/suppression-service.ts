/** SF-12: the workspace blocklist and the check that every intake of addresses uses. Addresses are never logged. */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { can, type Role } from '@osp/shared';
import { domainAndParents, normalizeAddress, normalizeDomain, suppressionHash, suppressionKeyId, type SuppressionKind } from '@osp/shared/suppression';
import type { ApiConfig } from './config.js';
import { ApiError, CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { audit, withLockedMembership, withManager } from './tenant-actions.js';

const addInput = z.strictObject({ kind: z.enum(['email', 'domain']), value: z.string().max(400) });
const listInput = z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.uuid().optional() });
const SELECT = { id: true, kind: true, value: true, createdAt: true } as const;

/**
 * Entries are for Owners and Admins. Anyone else is shown domains, without saying who listed them or when, and is
 * answered the same whether what they add was listed already.
 */
const manages = (role: Role) => can(role, 'workspace.update');

const unavailable = () => new ApiError(409, 'blocklist_unavailable', 'The blocklist key is missing or is not the one its entries were made with');

/** Entries made with another key would match nothing, so that stops the check instead of passing it. */
async function usableKey(tx: Tx, key: string | undefined, workspaceId: string): Promise<{ key: string; keyId: string }> {
  if (!key) throw unavailable();
  const keyId = suppressionKeyId(key);
  if (await tx.suppressionEntry.findFirst({ where: { workspaceId, keyId: { not: keyId } }, select: { id: true } })) throw unavailable();
  return { key, keyId };
}

export type Screening = 'clear' | 'blocked' | 'invalid';

/**
 * The check for intake: each address or domain given, in order. Only `clear` may become a contact or be accepted.
 * The caller holds the workspace lock, so that an entry cannot be added between this check and what it allows.
 */
export async function screen(tx: Tx, key: string | undefined, workspaceId: string, values: string[]): Promise<Screening[]> {
  const usable = await usableKey(tx, key, workspaceId);
  const hash = (kind: SuppressionKind, normalized: string) => suppressionHash(usable.key, workspaceId, kind, normalized);
  const wanted = values.map((value) => {
    const address = value.includes('@') ? normalizeAddress(value) : null;
    const domain = value.includes('@') ? address?.slice(address.lastIndexOf('@') + 1) : normalizeDomain(value);
    if (!domain) return null;
    return [...(address ? [hash('email', address)] : []), ...domainAndParents(domain).map((name) => hash('domain', name))];
  });
  const found = await tx.suppressionEntry.findMany({ where: { workspaceId, hash: { in: wanted.flatMap((hashes) => hashes ?? []) } }, select: { hash: true } });
  const blocked = new Set(found.map((entry) => entry.hash));
  return wanted.map((hashes) => (!hashes ? 'invalid' : hashes.some((one) => blocked.has(one)) ? 'blocked' : 'clear'));
}

/**
 * Erasure keeps only the keyed hash (ELIGIBILITY.md): the address is added, or taken off the entry it already has.
 * The caller holds the workspace lock and acts for an Owner or Admin.
 */
export async function suppressErased(tx: Tx, key: string | undefined, workspaceId: string, actorId: string, address: string): Promise<void> {
  const usable = await usableKey(tx, key, workspaceId);
  const normalized = normalizeAddress(address);
  if (!normalized) return;
  const hash = suppressionHash(usable.key, workspaceId, 'email', normalized);
  const where = { workspaceId_kind_hash: { workspaceId, kind: 'email', hash } };
  if (await tx.suppressionEntry.findUnique({ where, select: { id: true } })) {
    await tx.suppressionEntry.update({ where, data: { value: null }, select: { id: true } });
  } else {
    await tx.suppressionEntry.create({ data: { workspaceId, kind: 'email', hash, keyId: usable.keyId, createdById: actorId }, select: { id: true } });
  }
}

@Injectable()
export class SuppressionsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  list(actor: Actor, workspaceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    // Serialized with membership changes: a demoted Admin reads no address after the change (G13).
    return withLockedMembership(this.db, actor, workspace, async (tx, role) => {
      const { limit, cursor } = parse(listInput, query);
      const found = await tx.suppressionEntry.findMany({
        where: { workspaceId: workspace, ...(manages(role) ? {} : { kind: 'domain' }) },
        select: SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      return { items: found.slice(0, limit).map((entry) => (manages(role) ? entry : { kind: entry.kind, value: entry.value })), nextCursor: found.length > limit ? found[limit - 1]!.id : null };
    });
  }

  /** Any member may stop contact. Adding what is listed already changes nothing. */
  add(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return withLockedMembership(this.db, actor, workspace, async (tx, role) => {
      requirePermission(role, 'leads.manage');
      const input = parse(addInput, body);
      const value = input.kind === 'email' ? normalizeAddress(input.value) : normalizeDomain(input.value)?.replace(/^www\.(?=[^.]+\.)/, '');
      if (!value) throw new ApiError(422, 'validation_failed', 'Invalid fields: value');
      const usable = await usableKey(tx, this.config.suppressionKey, workspace);
      const hash = suppressionHash(usable.key, workspace, input.kind, value);
      const listed = await tx.suppressionEntry.findUnique({ where: { workspaceId_kind_hash: { workspaceId: workspace, kind: input.kind, hash } }, select: SELECT });
      const answer = <T>(entry: T) => (manages(role) ? entry : { kind: input.kind, value: input.kind === 'domain' ? value : null });
      if (listed) return answer(listed);
      const entry = await tx.suppressionEntry.create({
        data: { workspaceId: workspace, kind: input.kind, value, hash, keyId: usable.keyId, createdById: actor.id },
        select: SELECT,
      });
      await audit(tx, workspace, actor.id, 'suppression.added', 'suppression', entry.id);
      return answer(entry);
    });
  }

  /** An entry without an address is what erasure left, and is not managed here. */
  remove(actor: Actor, workspaceId: string, entryId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(entryId);
    return withManager(this.db, actor, workspace, 'workspace.update', async (tx) => {
      const { count } = await tx.suppressionEntry.deleteMany({ where: { workspaceId: workspace, id, value: { not: null } } });
      if (!count) {
        if (!(await tx.suppressionEntry.findFirst({ where: { workspaceId: workspace, id }, select: { id: true } }))) throw notFound();
        throw new ApiError(409, 'erasure_entry', 'This entry was left by an erasure request and cannot be removed');
      }
      await audit(tx, workspace, actor.id, 'suppression.removed', 'suppression', id);
    });
  }
}
