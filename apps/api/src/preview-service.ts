/**
 * SF-18: up to five leads with their evidence, feedback with a reason, and the ICP change that feedback proposes.
 * No score, nothing sent, no contact inferred. The proposal is computed from what is recorded, without AI, so no
 * lead data leaves the installation. Every read here is serialized with membership changes (G13).
 */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { addToCriteria, matchIcp, type IcpCriteria } from '@osp/shared';
import type { ApiConfig } from './config.js';
import { blockedContacts } from './contact-service.js';
import { assess, subjectOfLead } from './lead-score.js';
import { ApiError, CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { addMonths, retentionOf } from './signal-service.js';
import { audit, withLockedMembership } from './tenant-actions.js';

const SHOWN = 5;
const SIGNALS_SHOWN = 3;
export const LEAD_REASONS = ['role', 'industry', 'location', 'company_size', 'other'] as const;

const feedbackInput = z
  .strictObject({ previewId: z.uuid(), verdict: z.enum(['accept', 'reject']), reason: z.enum(LEAD_REASONS).optional(), identity: z.enum(['confirmed', 'unconfirmed']).optional() })
  .refine((input) => (input.verdict === 'reject') === (input.reason !== undefined), { path: ['reason'] });
const acceptInput = z.strictObject({
  baseVersion: z.int().positive(),
  /** A choice from the proposal; left out, all of it. */
  exclusions: z.strictObject({ titles: z.array(z.string()).max(50), countries: z.array(z.string()).max(50) }).partial().optional(),
});

/**
 * The workspace's contacts that may be shown: tied to the sources given or all of those named, within retention and
 * not blocked. A company's signals are evidence for its contacts.
 */
export async function leadsOf(tx: Tx, key: string | undefined, workspaceId: string, sourceIds: string[], ids?: string[]) {
  const { contactMonths } = await retentionOf(tx, workspaceId);
  const contacts = (await tx.contact.findMany({ where: { workspaceId, ...(ids ? { id: { in: ids } } : {}) } })).filter(
    (contact) => addMonths(contact.collectedAt, contactMonths).getTime() > Date.now(),
  );
  const companyIds = [...new Set(contacts.flatMap((contact) => contact.companyId ?? []))];
  const companies = await tx.company.findMany({
    where: { workspaceId, id: { in: companyIds } },
    select: {
      id: true,
      name: true,
      domain: true,
      country: true,
      facts: { select: { field: true, value: true } },
      signals: {
        where: { signal: { sightings: { some: { sourceId: { in: sourceIds } } } } },
        select: { identity: true, signal: { select: { id: true, title: true, url: true, type: true, datedAt: true } } },
      },
    },
  });
  const byId = new Map(companies.map((company) => [company.id, company]));
  const records = await tx.processingRecord.findMany({
    where: { workspaceId, contactId: { in: contacts.map((contact) => contact.id) } },
    select: { contactId: true, basis: true, origin: true, sourceId: true, collectedAt: true },
    orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
  });
  const processing = new Map<string, typeof records>();
  for (const record of records) processing.set(record.contactId!, [...(processing.get(record.contactId!) ?? []), record]);

  const leads = contacts.map((contact) => {
    const company = contact.companyId ? byId.get(contact.companyId)! : null;
    const signals = (company?.signals ?? [])
      .map(({ signal, identity }) => ({ ...signal, identity }))
      .sort((x, y) => y.datedAt.getTime() - x.datedAt.getTime() || (x.id < y.id ? -1 : 1));
    return { contact, company, signals, processing: (processing.get(contact.id) ?? []).map(({ basis, origin, sourceId, collectedAt }) => ({ basis, origin, sourceId, collectedAt })) };
  });
  // A preview that was made already names its contacts; a new one takes them from the agent's sources.
  const tied = ids ? leads : leads.filter((lead) => lead.signals.length || lead.processing.some((record) => record.sourceId && sourceIds.includes(record.sourceId)));
  const blocked = await blockedContacts(
    tx,
    key,
    workspaceId,
    tied.map((lead) => ({ email: lead.contact.email, domains: [lead.company?.domain ?? null] })),
  );
  return tied.filter((_lead, index) => !blocked[index]);
}
type Lead = Awaited<ReturnType<typeof leadsOf>>[number];

/** Only what is recorded. The rest is unknown. */
const match = (criteria: IcpCriteria, lead: Lead) => matchIcp(criteria, subjectOfLead(lead));

async function criteriaOf(tx: Tx, workspaceId: string, icpId: string, version: number): Promise<IcpCriteria> {
  const row = await tx.icpVersion.findFirstOrThrow({ where: { workspaceId, icpId, version }, select: { criteria: true } });
  return row.criteria as unknown as IcpCriteria;
}

const same = (value: string) => value.trim().toLowerCase();
const distinct = (values: string[]) => [...new Map(values.map((value) => [same(value), value])).values()].sort();

/**
 * What the rejections would add to the ICP's exclusions: the rejected lead's job title for role, its company's
 * country for location. Nothing else about a lead is recorded that an ICP describes.
 */
function proposalFrom(criteria: IcpCriteria, baseVersion: number, rejected: Array<{ reason: string; lead: Lead }>) {
  const fresh = (field: 'titles' | 'countries', values: Array<string | null | undefined>) => {
    const have = new Set(criteria.exclusions[field].map(same));
    return distinct(values.flatMap((value) => (value && !have.has(same(value)) ? [value] : [])));
  };
  const of = (reason: string) => rejected.filter((entry) => entry.reason === reason).map((entry) => entry.lead);
  const exclusions = { titles: fresh('titles', of('role').map((lead) => lead.contact.jobTitle)), countries: fresh('countries', of('location').map((lead) => lead.company?.country)) };
  const nothingRecorded = distinct(
    rejected
      .filter(({ reason, lead }) => reason === 'industry' || reason === 'company_size' || (reason === 'role' && !lead.contact.jobTitle) || (reason === 'location' && !lead.company?.country))
      .map((entry) => entry.reason),
  );
  if (!exclusions.titles.length && !exclusions.countries.length && !nothingRecorded.length) return null;
  return { baseVersion, exclusions, nothingRecorded };
}

@Injectable()
export class PreviewsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Reads and writes alike hold the workspace lock, so a removal or demotion cannot pass them (G13). */
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, (tx, role) => {
      requirePermission(role, 'leads.manage');
      return fn(tx);
    });
  }

  private async find(tx: Tx, workspaceId: string, previewId: string, agentId?: string) {
    const preview = await tx.previewRun.findFirst({ where: { workspaceId, id: previewId, agentId } });
    if (!preview) throw notFound();
    return preview;
  }

  private async sourcesOf(tx: Tx, workspaceId: string, agentId: string) {
    return (await tx.agentSource.findMany({ where: { workspaceId, agentId }, select: { sourceId: true } })).map((entry) => entry.sourceId);
  }

  /** The preview's leads that may still be shown, in the order it showed them. */
  private async shown(tx: Tx, workspaceId: string, preview: { agentId: string; contactIds: string[] }) {
    const leads = await leadsOf(tx, this.config.suppressionKey, workspaceId, await this.sourcesOf(tx, workspaceId, preview.agentId), preview.contactIds);
    const byId = new Map(leads.map((lead) => [lead.contact.id, lead]));
    return preview.contactIds.flatMap((id) => byId.get(id) ?? []);
  }

  private async view(tx: Tx, workspaceId: string, previewId: string, agentId: string) {
    const preview = await this.find(tx, workspaceId, previewId, agentId);
    const leads = await this.shown(tx, workspaceId, preview);
    const criteria = await criteriaOf(tx, workspaceId, preview.icpId, preview.icpVersion);
    const profile = await tx.icpProfile.findFirstOrThrow({ where: { workspaceId, id: preview.icpId }, select: { id: true, name: true, currentVersion: true } });
    const given = new Map((await tx.leadFeedback.findMany({ where: { workspaceId, previewId } })).map((entry) => [entry.contactId, entry]));
    const rejected = leads.flatMap((lead) => {
      const reason = given.get(lead.contact.id)?.reason;
      return reason ? [{ reason, lead }] : [];
    });
    return {
      id: preview.id,
      agentId: preview.agentId,
      createdAt: preview.createdAt,
      icp: { id: profile.id, name: profile.name, version: preview.icpVersion },
      results: leads.map((lead) => {
        const { contact, company } = lead;
        const feedback = given.get(contact.id);
        return {
          leadId: contact.id,
          contact: { firstName: contact.firstName, lastName: contact.lastName, jobTitle: contact.jobTitle, verification: contact.verification },
          company: company && { id: company.id, name: company.name, country: company.country },
          icp: match(criteria, lead),
          score: assess(lead, [{ id: preview.icpId, criteria }]).score,
          evidence: { processing: lead.processing, signals: lead.signals.slice(0, SIGNALS_SHOWN) },
          // Never eligible here: a preview gives no permission to contact.
          eligibility: 'unknown',
          feedback: feedback ? { verdict: feedback.verdict, reason: feedback.reason, identity: feedback.identityConfidence } : null,
        };
      }),
      proposal: proposalFrom(await criteriaOf(tx, workspaceId, profile.id, profile.currentVersion), profile.currentVersion, rejected),
    };
  }

  create(actor: Actor, workspaceId: string, agentId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(agentId);
    return this.locked(actor, workspace, async (tx) => {
      const agent = await tx.agent.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: { icpId: true } });
      if (!agent) throw notFound();
      if (!agent.icpId) throw new ApiError(409, 'no_icp', 'Give the agent an ICP first');
      const profile = await tx.icpProfile.findFirstOrThrow({ where: { workspaceId: workspace, id: agent.icpId }, select: { currentVersion: true } });
      const criteria = await criteriaOf(tx, workspace, agent.icpId, profile.currentVersion);
      const leads = await leadsOf(tx, this.config.suppressionKey, workspace, await this.sourcesOf(tx, workspace, id));
      const newest = (lead: Lead) => lead.signals[0]?.datedAt.getTime() ?? 0;
      // A known mismatch is not a lead. Then: matches first, newest evidence, newest contact.
      const chosen = leads
        .map((lead) => ({ lead, outcome: match(criteria, lead).outcome }))
        .filter((entry) => entry.outcome !== 'no_match')
        .sort(
          (x, y) =>
            Number(y.outcome === 'match') - Number(x.outcome === 'match') ||
            newest(y.lead) - newest(x.lead) ||
            y.lead.contact.createdAt.getTime() - x.lead.contact.createdAt.getTime() ||
            (x.lead.contact.id < y.lead.contact.id ? -1 : 1),
        )
        .slice(0, SHOWN);
      const preview = await tx.previewRun.create({
        data: { workspaceId: workspace, agentId: id, icpId: agent.icpId, icpVersion: profile.currentVersion, contactIds: chosen.map((entry) => entry.lead.contact.id), createdById: actor.id },
        select: { id: true },
      });
      await audit(tx, workspace, actor.id, 'preview.created', 'preview', preview.id);
      return this.view(tx, workspace, preview.id, id);
    });
  }

  get(actor: Actor, workspaceId: string, agentId: string, previewId: string) {
    const workspace = uuid(workspaceId);
    const [agent, preview] = [uuid(agentId), uuid(previewId)];
    return this.locked(actor, workspace, (tx) => this.view(tx, workspace, preview, agent));
  }

  feedback(actor: Actor, workspaceId: string, leadId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const contactId = uuid(leadId);
    return this.locked(actor, workspace, async (tx) => {
      const { previewId, verdict, reason = null, identity = null } = parse(feedbackInput, body);
      const preview = await this.find(tx, workspace, previewId);
      // Only a lead that the preview shows, and still may.
      if (!(await this.shown(tx, workspace, preview)).some((lead) => lead.contact.id === contactId)) throw notFound();
      const data = { verdict, reason, identityConfidence: identity, createdById: actor.id };
      await tx.leadFeedback.upsert({
        where: { previewId_contactId: { previewId, contactId } },
        create: { previewId, contactId, workspaceId: workspace, ...data },
        update: { ...data, createdAt: new Date() },
        select: { previewId: true },
      });
      await audit(tx, workspace, actor.id, 'lead.feedback', 'contact', contactId);
      return { verdict, reason, identity };
    });
  }

  /** The proposed exclusions, or a choice of them, as a new ICP version. Discarding is doing nothing. */
  accept(actor: Actor, workspaceId: string, agentId: string, previewId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const [agent, id] = [uuid(agentId), uuid(previewId)];
    return this.locked(actor, workspace, async (tx) => {
      const input = parse(acceptInput, body);
      const { icp, proposal } = await this.view(tx, workspace, id, agent);
      if (!proposal) throw new ApiError(409, 'proposal_unavailable', 'This preview proposes no change');
      if (proposal.baseVersion !== input.baseVersion) throw new ApiError(409, 'version_conflict', 'This ICP changed since it was read; read it again');
      const chosen = { titles: [], countries: [], ...(input.exclusions ?? proposal.exclusions) };
      if ((['titles', 'countries'] as const).some((field) => chosen[field].some((value) => !proposal.exclusions[field].includes(value)))) {
        throw new ApiError(409, 'not_proposed', 'Only proposed values can be accepted; edit the ICP to add others');
      }
      if (!chosen.titles.length && !chosen.countries.length) throw new ApiError(409, 'proposal_unavailable', 'Nothing was chosen');
      const criteria = addToCriteria(await criteriaOf(tx, workspace, icp.id, proposal.baseVersion), { exclusions: chosen });
      const version = proposal.baseVersion + 1;
      await tx.icpVersion.create({ data: { icpId: icp.id, workspaceId: workspace, version, criteria, source: 'proposal', createdById: actor.id }, select: { version: true } });
      await tx.icpProfile.update({ where: { id: icp.id }, data: { currentVersion: version }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'icp.proposal_accepted', 'icp', icp.id);
      return { id: icp.id, version, criteria };
    });
  }
}
