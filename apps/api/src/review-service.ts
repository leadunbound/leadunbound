/**
 * P04: the lead review queue. A lead is a contact without a decision; a person approves or rejects it. Approval
 * grants no eligibility and sends nothing. Blocked and expired contacts are never queued.
 */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import type { ApiConfig } from './config.js';
import { CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { assess, currentIcps } from './lead-score.js';
import { LEAD_REASONS, leadsOf } from './preview-service.js';
import { audit, withLockedMembership } from './tenant-actions.js';

const SIGNALS_SHOWN = 3;
const queueQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().regex(/^\d{1,3}_\d{1,15}_[0-9a-f-]{36}$/).optional() });
/** A place in the ranking: the score, then how long it has waited. It stays valid when that lead has been decided. */
type Place = { total: number; since: number; id: string };
const byRank = (x: Place, y: Place) => y.total - x.total || x.since - y.since || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const placeOf = (cursor: string): Place => {
  const [total, since, id] = cursor.split('_');
  return { total: Number(total), since: Number(since), id: id! };
};
const reviewInput = z
  .strictObject({ decision: z.enum(['approve', 'reject']), reason: z.enum(LEAD_REASONS).optional() })
  .refine((input) => (input.decision === 'reject') === (input.reason !== undefined), { path: ['reason'] });

@Injectable()
export class ReviewService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Reads and writes alike hold the workspace lock (G13). */
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, (tx, role) => {
      requirePermission(role, 'leads.manage');
      return fn(tx);
    });
  }

  /** The contacts that may be shown, of those named, in the order named. */
  private async leads(tx: Tx, workspaceId: string, ids: string[]) {
    const sources = (await tx.signalSource.findMany({ where: { workspaceId }, select: { id: true } })).map((source) => source.id);
    const found = await leadsOf(tx, this.config.suppressionKey, workspaceId, sources, ids);
    const byId = new Map(found.map((lead) => [lead.contact.id, lead]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  queue(actor: Actor, workspaceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    return this.locked(actor, workspace, async (tx) => {
      const { limit, cursor } = parse(queueQuery, query);
      const decided = (await tx.leadReview.findMany({ where: { workspaceId: workspace }, select: { contactId: true } })).map((one) => one.contactId);
      const undecided = await tx.contact.findMany({ where: { workspaceId: workspace, id: { notIn: decided } }, select: { id: true } });
      // Ranked before it is cut into pages; blocked and expired contacts are never among them.
      const leads = await this.leads(tx, workspace, undecided.map((contact) => contact.id));
      const icps = await currentIcps(tx, workspace);
      const ranked = leads
        .map((lead) => {
          const assessed = assess(lead, icps);
          return { lead, ...assessed, place: { total: assessed.score.total, since: lead.contact.createdAt.getTime(), id: lead.contact.id } };
        })
        .sort((x, y) => byRank(x.place, y.place));
      const rest = cursor ? ranked.filter((entry) => byRank(entry.place, placeOf(cursor)) > 0) : ranked;
      const page = rest.slice(0, limit);
      const last = page.at(-1)?.place;
      return {
        items: page.map(({ lead: { contact, company, signals, processing }, icp, score }) => ({
          leadId: contact.id,
          icp,
          score,
          contact: { email: contact.email, firstName: contact.firstName, lastName: contact.lastName, jobTitle: contact.jobTitle, verification: contact.verification },
          company: company && { id: company.id, name: company.name, country: company.country },
          evidence: { processing, signals: signals.slice(0, SIGNALS_SHOWN) },
          review: null,
        })),
        nextCursor: rest.length > limit && last ? `${last.total}_${last.since}_${last.id}` : null,
      };
    });
  }

  decide(actor: Actor, workspaceId: string, leadId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const contactId = uuid(leadId);
    return this.locked(actor, workspace, async (tx) => {
      const { decision, reason = null } = parse(reviewInput, body);
      if (!(await this.leads(tx, workspace, [contactId])).length) throw notFound();
      const state = decision === 'approve' ? 'approved' : 'rejected';
      const before = await tx.leadReview.findUnique({ where: { contactId }, select: { state: true, reason: true, decidedById: true, decidedAt: true } });
      // The same decision again changes nothing, so the first actor and time stand.
      let held = before && before.state === state && before.reason === reason ? before : null;
      if (!held) {
        const data = { state, reason, decidedById: actor.id, decidedAt: new Date() };
        await tx.leadReview.upsert({ where: { contactId }, create: { contactId, workspaceId: workspace, ...data }, update: data, select: { contactId: true } });
        await audit(tx, workspace, actor.id, `lead.${state}`, 'contact', contactId);
        held = data;
      }
      return { state: held.state, reason: held.reason, decidedBy: held.decidedById, decidedAt: held.decidedAt };
    });
  }
}
