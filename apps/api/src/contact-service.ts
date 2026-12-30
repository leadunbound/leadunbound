/**
 * SF-13: contacts, the processing record of each intake, lists and privacy requests. Nothing here infers a value or
 * grants eligibility (ELIGIBILITY.md). Values are never written to logs or the audit log.
 */
import { assess, currentIcps } from './lead-score.js';
import { leadsOf } from './preview-service.js';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { can, type Role } from '@osp/shared';
import { normalizeAddress } from '@osp/shared/suppression';
import type { ApiConfig } from './config.js';
import { blocklistOf, eligibilityOf } from './eligibility-read.js';
import { ApiError, CONFIG, DB, notFound, parse, requirePermission, uuid, type Actor } from './http.js';
import { addMonths, retentionOf } from './signal-service.js';
import { screen, suppressErased } from './suppression-service.js';
import { audit, withLockedMembership } from './tenant-actions.js';

export const BASES = ['consent', 'contract', 'legal_obligation', 'vital_interests', 'public_task', 'legitimate_interests'] as const;

const text = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max).refine((value) => !value.includes('\u0000')));
export const contactFields = {
  // As CSV import accepts and stores an address (PG-07).
  email: z
    .string()
    .transform((value) => value.normalize('NFC').trim().toLowerCase())
    .pipe(z.string().max(254).regex(/^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\].]+$/u))
    .refine((value) => normalizeAddress(value) !== null)
    .nullable(),
  firstName: text(100).nullable(),
  lastName: text(100).nullable(),
  jobTitle: text(200).nullable(),
  companyId: z.uuid().nullable(),
  country: z.string().regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase()).nullable(),
  language: z.string().regex(/^[A-Za-z]{2,3}$/).transform((value) => value.toLowerCase()).nullable(),
  // Where each came from (CR-002 N11); left unsaid, the intake path decides.
  countrySource: z.enum(['stated', 'entered']),
  languageSource: z.enum(['stated', 'entered']),
};
/** A source is only given together with its value. */
const sourcesPaired = (input: { country?: string | null; countrySource?: string; language?: string | null; languageSource?: string }) =>
  (input.countrySource === undefined || !!input.country) && (input.languageSource === undefined || !!input.language);
const PAIRED = { path: ['countrySource'] };
export const identified = (contact: { email?: string | null; firstName?: string | null; lastName?: string | null }) => !!(contact.email || contact.firstName || contact.lastName);
const contactInput = z
  .strictObject(contactFields)
  .partial()
  .extend({ sourceId: z.uuid(), basis: z.enum(BASES), collectedOn: z.iso.date().optional() });
const createInput = contactInput.refine(sourcesPaired, PAIRED);
/** A contact as the workspace's own system sends it (SF-16): the source is the one it signs for. */
export const newContact = contactInput.omit({ sourceId: true }).refine(sourcesPaired, PAIRED);
const changeInput = z
  .strictObject(contactFields)
  .partial()
  .refine((input) => Object.keys(input).length > 0)
  .refine((input) => (input.countrySource === undefined || !!input.country) && (input.languageSource === undefined || !!input.language), PAIRED);
const listQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.uuid().optional(), listId: z.uuid().optional() });
const listInput = z.strictObject({ name: text(100) });

const SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  jobTitle: true,
  companyId: true,
  country: true,
  countrySource: true,
  language: true,
  languageSource: true,
  verification: true,
  firstOrigin: true,
  collectedAt: true,
  createdAt: true,
} as const;

async function findContact(tx: Tx, workspaceId: string, id: string) {
  const contact = await tx.contact.findUnique({ where: { workspaceId_id: { workspaceId, id } }, select: SELECT });
  if (!contact) throw notFound();
  return contact;
}
type Contact = Awaited<ReturnType<typeof findContact>>;

const view = (contact: Contact, months: number) => ({ ...contact, retentionUntil: addMonths(contact.collectedAt, months) });
const contactView = async (tx: Tx, workspaceId: string, contact: Contact) => view(contact, (await retentionOf(tx, workspaceId)).contactMonths);

/** Everything held about one person. */
async function fullView(tx: Tx, workspaceId: string, id: string) {
  const contact = await findContact(tx, workspaceId, id);
  const processing = await tx.processingRecord.findMany({
    where: { workspaceId, contactId: id },
    select: { basis: true, origin: true, sourceId: true, collectedAt: true, recordedById: true, recordedAt: true },
    orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
  });
  const members = await tx.listMember.findMany({ where: { workspaceId, contactId: id }, select: { listId: true } });
  const lists = await tx.contactList.findMany({
    where: { workspaceId, id: { in: members.map((member) => member.listId) } },
    select: { id: true, name: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const review = await tx.leadReview.findFirst({ where: { workspaceId, contactId: id }, select: { state: true, reason: true, decidedById: true, decidedAt: true } });
  return {
    ...(await contactView(tx, workspaceId, contact)),
    review: review && { state: review.state, reason: review.reason, decidedBy: review.decidedById, decidedAt: review.decidedAt },
    processing: processing.map(({ recordedById, ...record }) => ({ ...record, recordedBy: recordedById })),
    lists,
  };
}

/**
 * The blocklist check for contacts' addresses and company domains, in one query. Every path that stores or changes
 * either one goes through here, and nothing passes when the list cannot be checked.
 */
export async function blockedContacts(tx: Tx, key: string | undefined, workspaceId: string, contacts: Array<{ email: string | null; domains: Array<string | null> }>): Promise<boolean[]> {
  const values = contacts.flatMap((contact) => [contact.email ?? '', ...contact.domains.map((domain) => domain ?? '')]);
  const screened = await screen(tx, key, workspaceId, values);
  let next = 0;
  return contacts.map((contact) => {
    const [address, ...sites] = screened.slice(next, (next += 1 + contact.domains.length));
    // An address must be clear. A company may have no domain, or one that no entry could name.
    return (!!contact.email && address !== 'clear') || sites.includes('blocked');
  });
}

async function domainsOf(tx: Tx, workspaceId: string, ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  const companies = await tx.company.findMany({ where: { workspaceId, id: { in: wanted } }, select: { id: true, domain: true } });
  if (companies.length !== wanted.length) throw notFound();
  return new Map(companies.map((company) => [company.id, company.domain]));
}

const blockedError = () => new ApiError(409, 'blocked', 'The address or the company domain is on the blocklist');

/** The day a contact was collected, today if unsaid: not in the future and not already past retention. */
export async function collectionDay(tx: Tx, workspaceId: string, collectedOn: string | undefined): Promise<Date> {
  const collectedAt = new Date(collectedOn ?? new Date().toISOString().slice(0, 10));
  if (collectedAt.getTime() > Date.now()) throw new ApiError(422, 'validation_failed', 'Invalid fields: collectedOn');
  if (addMonths(collectedAt, (await retentionOf(tx, workspaceId)).contactMonths).getTime() <= Date.now()) {
    throw new ApiError(409, 'past_retention', 'The collection date is older than the retention period for contacts');
  }
  return collectedAt;
}

export interface Intake {
  origin: 'manual' | 'imported' | 'webhook' | 'discovered';
  sourceId: string;
  basis: (typeof BASES)[number];
  /** A day; retention runs from the first one. */
  collectedAt: Date;
  contact: Partial<{ email: string | null; firstName: string | null; lastName: string | null; jobTitle: string | null; companyId: string | null; country: string | null; language: string | null; countrySource: 'stated' | 'entered'; languageSource: 'stated' | 'entered' }>;
}

export type IntakeResult = { outcome: 'blocked' } | { outcome: 'created' | 'existing'; id: string };

/**
 * The one way contacts are stored: manual entry, CSV import (SF-14) and webhook intake (SF-16). The caller holds the
 * workspace lock and has validated the values. An address the workspace already has keeps its values and first
 * origin, and gains a processing record.
 */
export async function intakeContacts(tx: Tx, key: string | undefined, workspaceId: string, actorId: string, intakes: Intake[]): Promise<IntakeResult[]> {
  const domains = await domainsOf(tx, workspaceId, intakes.map((intake) => intake.contact.companyId));
  const blocked = await blockedContacts(
    tx,
    key,
    workspaceId,
    intakes.map(({ contact }) => ({ email: contact.email ?? null, domains: [contact.companyId ? domains.get(contact.companyId)! : null] })),
  );
  const keys = intakes.map(({ contact }) => (contact.email ? normalizeAddress(contact.email) : null));
  const found = await tx.contact.findMany({ where: { workspaceId, emailKey: { in: keys.filter((one): one is string => one !== null) } }, select: { id: true, emailKey: true } });
  const byKey = new Map(found.map((contact) => [contact.emailKey!, contact.id]));
  const existingRecords = await tx.processingRecord.findMany({
    where: { workspaceId, contactId: { in: found.map((contact) => contact.id) } },
    select: { contactId: true, basis: true, origin: true, sourceId: true, collectedAt: true },
  });
  const signature = (record: { contactId: string | null; basis: string; origin: string; sourceId: string | null; collectedAt: Date }) =>
    [record.contactId, record.basis, record.origin, record.sourceId, record.collectedAt.getTime()].join(' ');
  const recorded = new Set(existingRecords.map(signature));

  const contacts = [];
  const records = [];
  const results: IntakeResult[] = [];
  for (const [index, intake] of intakes.entries()) {
    if (blocked[index]) {
      results.push({ outcome: 'blocked' });
      continue;
    }
    const emailKey = keys[index]!;
    let id = emailKey ? byKey.get(emailKey) : undefined;
    const created = !id;
    if (!id) {
      id = randomUUID();
      // The workspace's own system states a value unless it says otherwise; a person or their file enters it.
      const unsaid = intake.origin === 'webhook' ? 'stated' : 'entered';
      const { country, language, countrySource, languageSource } = intake.contact;
      const place = { countrySource: country ? (countrySource ?? unsaid) : null, languageSource: language ? (languageSource ?? unsaid) : null };
      contacts.push({ ...intake.contact, ...place, id, workspaceId, emailKey, firstOrigin: intake.origin, collectedAt: intake.collectedAt });
      if (emailKey) byKey.set(emailKey, id);
    }
    const record = { contactId: id, basis: intake.basis, origin: intake.origin, sourceId: intake.sourceId, collectedAt: intake.collectedAt };
    // The same intake again adds nothing.
    if (!recorded.has(signature(record))) {
      recorded.add(signature(record));
      records.push({ ...record, workspaceId, recordedById: actorId });
    }
    results.push({ outcome: created ? 'created' : 'existing', id });
  }

  await tx.contact.createMany({ data: contacts });
  await tx.processingRecord.createMany({ data: records });
  // A company with contacts is in use, so its retention clock moves.
  const companies = contacts.flatMap((contact) => contact.companyId ?? []);
  if (companies.length) await tx.company.updateMany({ where: { workspaceId, id: { in: companies } }, data: { lastActivityAt: new Date() } });
  await tx.auditLog.createMany({ data: contacts.map(({ id }) => ({ workspaceId, actorUserId: actorId, action: 'contact.created', targetType: 'contact', targetId: id })) });
  return results;
}

/**
 * ICP outcome and score of the contacts that may be treated as leads. Shown to Owners and Admins only: a blocked
 * contact has none, and Members are not told which addresses are on the blocklist.
 */
async function scoresOf(tx: Tx, key: string | undefined, workspaceId: string, ids: string[]) {
  const sources = (await tx.signalSource.findMany({ where: { workspaceId }, select: { id: true } })).map((source) => source.id);
  const icps = await currentIcps(tx, workspaceId);
  // While the blocklist cannot be checked nothing is scored, and the contacts themselves still load.
  const leads = await leadsOf(tx, key, workspaceId, sources, ids).catch((error: unknown) => {
    if (error instanceof ApiError) return [];
    throw error;
  });
  return new Map(leads.map((lead) => [lead.contact.id, assess(lead, icps)]));
}

/** What AI tasks were given about a person, and answered, goes with them (R-49). The task record stays. */
async function dropTaskText(tx: Tx, workspaceId: string, contactId: string): Promise<void> {
  await tx.$executeRaw`DELETE FROM ai_task_payloads WHERE workspace_id = ${workspaceId}::uuid AND task_id IN (
    SELECT task_id FROM outreach_proposals WHERE contact_id = ${contactId}::uuid
    UNION SELECT p.task_id FROM inbox_proposals p JOIN conversations c ON c.id = p.conversation_id WHERE c.contact_id = ${contactId}::uuid)`;
}

@Injectable()
export class ContactsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Writes hold the workspace lock, so the blocklist cannot change between its check and what it allows. */
  private write<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, (tx, role) => {
      requirePermission(role, 'leads.manage');
      return fn(tx, role);
    });
  }

  /** Reads of lead data are serialized with membership changes like writes (G13, R-05). */
  private read<T>(actor: Actor, workspaceId: string, fn: (tx: Tx, role: Role) => Promise<T>): Promise<T> {
    return withLockedMembership(this.db, actor, workspaceId, fn);
  }

  /** Answering a privacy request is for Owners and Admins. */
  private manage<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.write(actor, workspaceId, (tx, role) => {
      requirePermission(role, 'workspace.update');
      return fn(tx);
    });
  }

  list(actor: Actor, workspaceId: string, query: unknown) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx, role) => {
      const { limit, cursor, listId } = parse(listQuery, query);
      const members = listId ? await tx.listMember.findMany({ where: { workspaceId: workspace, listId }, select: { contactId: true } }) : null;
      const found = await tx.contact.findMany({
        where: { workspaceId: workspace, ...(members ? { id: { in: members.map((member) => member.contactId) } } : {}) },
        select: SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const { contactMonths } = await retentionOf(tx, workspace);
      const items = found.slice(0, limit).map((contact) => view(contact, contactMonths));
      const nextCursor = found.length > limit ? found[limit - 1]!.id : null;
      // Eligibility is for Owners and Admins: Members are not told which addresses are on the blocklist.
      if (!can(role, 'outreach.approve')) return { items, nextCursor };
      const companies = await tx.company.findMany({ where: { workspaceId: workspace, id: { in: items.flatMap((item) => item.companyId ?? []) } }, select: { id: true, domain: true } });
      const domains = new Map(companies.map((company) => [company.id, company.domain]));
      const blocklist = await blocklistOf(
        () => blockedContacts(tx, this.config.suppressionKey, workspace, items.map((item) => ({ email: item.email, domains: [item.companyId ? (domains.get(item.companyId) ?? null) : null] }))),
        items.length,
      );
      const decided = await eligibilityOf(tx, workspace, items, blocklist);
      const scores = await scoresOf(tx, this.config.suppressionKey, workspace, items.map((item) => item.id));
      return { items: items.map((item, index) => ({ ...item, eligibility: decided[index]!.result, score: scores.get(item.id)?.score ?? null })), nextCursor };
    });
  }

  get(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.read(actor, workspace, async (tx, role) => {
      const held = await fullView(tx, workspace, id);
      if (!can(role, 'outreach.approve')) return held;
      const assessed = (await scoresOf(tx, this.config.suppressionKey, workspace, [id])).get(id);
      return { ...held, icp: assessed?.icp ?? null, score: assessed?.score ?? null };
    });
  }

  create(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return this.write(actor, workspace, async (tx, role) => {
      const { sourceId, basis, collectedOn, ...contact } = parse(createInput, body);
      if (!identified(contact)) throw new ApiError(422, 'validation_failed', 'Invalid fields: email, firstName, lastName');
      const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id: sourceId } }, select: { kind: true } });
      if (!source) throw notFound();
      // Notices and feeds name people who are not to become contacts (CR-004 2).
      if (source.kind !== 'manual') throw new ApiError(422, 'validation_failed', 'Invalid fields: sourceId');
      const collectedAt = await collectionDay(tx, workspace, collectedOn);
      const [result] = await intakeContacts(tx, this.config.suppressionKey, workspace, actor.id, [{ origin: 'manual', sourceId, basis, collectedAt, contact }]);
      if (result!.outcome === 'blocked') {
        // Members cannot read the blocklist, so a refusal does not name it to them.
        if (!can(role, 'workspace.update')) throw new ApiError(409, 'contact_refused', 'This contact cannot be recorded. Ask an Owner or Admin');
        throw blockedError();
      }
      const { id, outcome } = result!;
      const created = outcome === 'created';
      return { created, contact: await contactView(tx, workspace, await findContact(tx, workspace, id)) };
    });
  }

  correct(actor: Actor, workspaceId: string, contactId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.manage(actor, workspace, async (tx) => {
      const input = parse(changeInput, body);
      const before = await findContact(tx, workspace, id);
      const after = { ...before, ...input };
      if (!identified(after)) throw new ApiError(422, 'validation_failed', 'Invalid fields: email, firstName, lastName');
      const moved = after.email !== before.email || after.companyId !== before.companyId;
      if (moved) {
        const domains = await domainsOf(tx, workspace, [after.companyId]);
        const [refused] = await blockedContacts(tx, this.config.suppressionKey, workspace, [{ email: after.email, domains: [after.companyId ? domains.get(after.companyId)! : null] }]);
        if (refused) throw blockedError();
      }
      const emailKey = after.email ? normalizeAddress(after.email) : null;
      if (emailKey && (await tx.contact.findFirst({ where: { workspaceId: workspace, emailKey, id: { not: id } }, select: { id: true } }))) {
        throw new ApiError(409, 'duplicate_contact', 'Another contact has this address');
      }
      // A changed value is a person's entry; one left as it was keeps its source.
      const place: { countrySource?: string | null; languageSource?: string | null } = {};
      for (const field of ['country', 'language'] as const) {
        const value = input[field];
        const given = input[`${field}Source`];
        if (value !== undefined && (value !== before[field] || given)) place[`${field}Source`] = value === null ? null : (given ?? 'entered');
      }
      await tx.contact.update({ where: { workspaceId_id: { workspaceId: workspace, id } }, data: { ...input, ...place, emailKey }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'contact.corrected', 'contact', id);
      return fullView(tx, workspace, id);
    });
  }

  export(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.manage(actor, workspace, async (tx) => {
      const held = await fullView(tx, workspace, id);
      const where = { workspaceId: workspace, contactId: id };
      const permissions = await tx.contactPermission.findMany({ where, orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }] });
      const consent = await tx.consentEvidence.findMany({ where, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] });
      const qualifications = await tx.leadQualification.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const messages = await tx.$queryRaw`SELECT e.address,d.step,d.version,d.subject,d.body,d.decision,d.decided_at AS "decidedAt",a.outcome,a.attempted_at AS "attemptedAt"
        FROM enrollments e JOIN message_drafts d ON d.enrollment_id=e.id LEFT JOIN outreach_attempts a ON a.draft_id=d.id
        WHERE e.workspace_id=${workspace}::uuid AND e.contact_id=${id}::uuid ORDER BY d.step,d.version,a.attempted_at`;
      await audit(tx, workspace, actor.id, 'contact.exported', 'contact', id);
      const conversations = await tx.$queryRaw`SELECT c.address,c.label,c.held,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('direction',m.direction,'subject',m.subject,'body',m.body,'at',m.at,'sendState',m.send_state) ORDER BY m.at),'[]'::jsonb) FROM inbox_messages m WHERE m.conversation_id=c.id) AS messages
        FROM conversations c WHERE c.contact_id=${id}::uuid AND c.workspace_id=${workspaceId}::uuid ORDER BY c.last_message_at`;
      return { ...held, permissions, consent, qualifications, messages, conversations };
    });
  }

  remove(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.manage(actor, workspace, async (tx) => {
      await dropTaskText(tx, workspace, id);
      const { count } = await tx.contact.deleteMany({ where: { workspaceId: workspace, id } });
      if (!count) throw notFound();
      await audit(tx, workspace, actor.id, 'contact.deleted', 'contact', id);
    });
  }

  /** Only the keyed hash of the address is left of the person, and it keeps intake from taking them in again. */
  erase(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.manage(actor, workspace, async (tx) => {
      const contact = await findContact(tx, workspace, id);
      if (contact.email) await suppressErased(tx, this.config.suppressionKey, workspace, actor.id, contact.email);
      // Not anonymous once a suppression entry carries the same moment, so they go with the person.
      await dropTaskText(tx, workspace, id);
      await tx.processingRecord.deleteMany({ where: { workspaceId: workspace, contactId: id } });
      await tx.contactPermission.deleteMany({ where: { workspaceId: workspace, contactId: id } });
      await tx.consentEvidence.deleteMany({ where: { workspaceId: workspace, contactId: id } });
      await tx.contact.delete({ where: { workspaceId_id: { workspaceId: workspace, id } }, select: { id: true } });
      await audit(tx, workspace, actor.id, 'contact.erased', 'contact', id);
    });
  }

  lists(actor: Actor, workspaceId: string) {
    const workspace = uuid(workspaceId);
    return this.read(actor, workspace, async (tx) => {
      const lists = await tx.contactList.findMany({ where: { workspaceId: workspace }, select: { id: true, name: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const counts = await tx.listMember.groupBy({ by: ['listId'], where: { workspaceId: workspace }, _count: true });
      const members = new Map(counts.map((row) => [row.listId, row._count]));
      return { items: lists.map((list) => ({ ...list, members: members.get(list.id) ?? 0 })) };
    });
  }

  createList(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return this.write(actor, workspace, async (tx) => {
      const { name } = parse(listInput, body);
      const list = await tx.contactList.create({ data: { workspaceId: workspace, name }, select: { id: true, name: true } });
      await audit(tx, workspace, actor.id, 'list.created', 'list', list.id);
      return list;
    });
  }

  setMember(actor: Actor, workspaceId: string, listId: string, contactId: string, member: boolean) {
    const workspace = uuid(workspaceId);
    const key = { listId: uuid(listId), contactId: uuid(contactId) };
    return this.write(actor, workspace, async (tx) => {
      await findContact(tx, workspace, key.contactId);
      if (!(await tx.contactList.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id: key.listId } }, select: { id: true } }))) throw notFound();
      if (member) await tx.listMember.createMany({ data: [{ workspaceId: workspace, ...key }], skipDuplicates: true });
      else await tx.listMember.deleteMany({ where: { workspaceId: workspace, ...key } });
    });
  }
}
