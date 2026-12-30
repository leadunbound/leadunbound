/** How a report of an event is stored: the one path for manual entry (API) and source ingestion (worker). */
import { createHash, randomUUID } from 'node:crypto';
import { classifySignal, contentKey, contradicts, titleKey, type ExclusionRule, type NormalizedSignal } from '@osp/shared';
import type { Tx } from './tenant.js';

const DAY = 86_400_000;
export const contentHash = (title: string, excerpt: string | null) => createHash('sha256').update(contentKey(title, excerpt)).digest('hex');

/**
 * The record a report belongs to, by the PG-06 rules applied to what is stored: a source's own id first, then
 * the address with the same title and no differing text, then the same title and excerpt. An expired excerpt
 * is still known by its hash.
 */
async function recordOf(tx: Tx, workspaceId: string, arriving: NormalizedSignal): Promise<string | null> {
  if (arriving.externalId) {
    const own = await tx.signalSighting.findFirst({
      where: { workspaceId, sourceId: arriving.sourceId, externalId: arriving.externalId },
      select: { signalId: true },
    });
    if (own) return own.signalId;
  }
  const hash = contentHash(arriving.title, arriving.excerpt);
  const candidates = await tx.signal.findMany({
    where: {
      workspaceId,
      OR: [{ url: arriving.url }, { sightings: { some: { url: arriving.url } } }, ...(arriving.excerpt === null ? [] : [{ contentHash: hash }])],
    },
    select: { id: true, title: true, url: true, contentHash: true, country: true, reported: true, eventAt: true, sightings: { select: { sourceId: true, externalId: true, url: true } } },
    orderBy: [{ retrievedAt: 'asc' }, { id: 'asc' }],
  });
  const match = candidates.find((record) => {
    // The same source gave another id: it says these are two items.
    const numberedApart = arriving.externalId !== null && record.sightings.some((seen) => seen.sourceId === arriving.sourceId && seen.externalId !== null);
    const eventDate = record.eventAt?.toISOString() ?? null;
    // A corrected country must not split the event: the report as it arrived before still matches.
    const before = record.reported as { country?: string | null } | null;
    const countries = before && 'country' in before ? [record.country, before.country ?? null] : [record.country];
    if (numberedApart || countries.every((country) => contradicts({ eventDate, country }, arriving))) return false;
    const sameText = arriving.excerpt !== null && record.contentHash === hash;
    const sameAddress = record.url === arriving.url || record.sightings.some((seen) => seen.url === arriving.url);
    // Text may only be missing: from this report, or from a record that was made without any.
    const textAgrees = arriving.excerpt === null || sameText || record.contentHash === contentHash(record.title, null);
    return sameText || (sameAddress && titleKey(record.title) === titleKey(arriving.title) && textAgrees);
  });
  return match?.id ?? null;
}

export interface ArrivingSignal {
  report: NormalizedSignal;
  origin: 'manual' | 'discovered' | 'webhook';
  eventAt: Date | null;
  place: { country: string | null; countrySource: string | null; language: string | null; languageSource: string | null };
  now: Date;
  signalDays: number;
}

/**
 * Stores a report, or adds its source to the record that holds the same event. `null` if it is new and already
 * past retention. The caller holds the workspace lock, so one event arriving twice at once is recorded once.
 */
export async function storeSignal(tx: Tx, workspaceId: string, arriving: ArrivingSignal): Promise<{ signalId: string; created: boolean } | null> {
  const { report, origin, eventAt, place, now } = arriving;
  const existing = await recordOf(tx, workspaceId, report);
  const signalId = existing ?? randomUUID();
  if (!existing) {
    const datedAt = eventAt && eventAt < now ? eventAt : now;
    if (datedAt.getTime() + arriving.signalDays * DAY <= now.getTime()) return null;
    // No provider is asked at intake, so the type is the source's, else a wording rule's (PG-11).
    const { type, basis } = classifySignal({ type: report.type, title: report.title, excerpt: report.excerpt });
    await tx.signal.create({
      data: {
        id: signalId,
        workspaceId,
        firstOrigin: origin,
        type,
        typeBasis: basis,
        title: report.title,
        url: report.url,
        eventAt,
        retrievedAt: now,
        datedAt,
        contentHash: contentHash(report.title, report.excerpt),
        excerpt: report.excerpt,
        ...place,
      },
      select: { id: true },
    });
  }
  const sighting = { workspaceId, signalId, sourceId: report.sourceId, url: report.url, externalId: report.externalId };
  if (!(await tx.signalSighting.findFirst({ where: sighting, select: { id: true } }))) {
    await tx.signalSighting.create({ data: { ...sighting, origin, retrievedAt: now }, select: { id: true } });
  }
  return { signalId, created: !existing };
}

/** A source's rules in the order they apply: the first that matches names the exclusion. */
export async function exclusionRules(tx: Tx, workspaceId: string, sourceId: string): Promise<Array<ExclusionRule & { id: string }>> {
  const rules = await tx.sourceExclusion.findMany({
    where: { workspaceId, sourceId },
    select: { id: true, field: true, value: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rules as Array<ExclusionRule & { id: string }>;
}

/** Counts what a rule kept out. Nothing of the excluded item itself is stored. */
export async function countExcluded(tx: Tx, ruleId: string, items: number, now: Date): Promise<void> {
  await tx.sourceExclusion.updateMany({ where: { id: ruleId }, data: { excludedCount: { increment: items }, lastExcludedAt: now } });
}
