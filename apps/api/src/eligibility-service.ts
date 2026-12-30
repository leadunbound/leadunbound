/**
 * P04 (ELIGIBILITY.md): policies per jurisdiction, the permission to contact a person under one, and the decision.
 * Owners and Admins only. No AI reaches any of it, and nothing here sends.
 */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import type { ApiConfig } from './config.js';
import { BASES, blockedContacts } from './contact-service.js';
import { blocklistOf, currentPolicies, eligibilityOf, POLICY } from './eligibility-read.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { audit, withManager } from './tenant-actions.js';

const CHANNELS = ['email'] as const;
const text = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max).refine((value) => !value.includes('\u0000')));
const past = z.iso.date().refine((day) => new Date(day).getTime() <= Date.now());

const policyInput = z
  .strictObject({
    jurisdiction: z.string().regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase()),
    channel: z.enum(CHANNELS),
    permittedBases: z.array(z.enum(BASES)).max(BASES.length),
    consentEvidenceRequired: z.boolean(),
    legalReviewer: text(100).optional(),
    reviewedOn: past.optional(),
  })
  // A review is a person and a date, or none.
  .refine((input) => (input.legalReviewer === undefined) === (input.reviewedOn === undefined), { path: ['reviewedOn'] });

const permissionInput = z
  .strictObject({
    channel: z.enum(CHANNELS),
    basis: z.enum(BASES),
    evidenceRefs: z.array(text(200)).max(10).default([]),
    consent: z.strictObject({ agreed: text(500), textVersion: text(100), agreedAt: past, method: text(200), proofReference: text(200) }).optional(),
    /** The last day it counts. */
    expiresOn: z.iso.date().refine((day) => new Date(`${day}T23:59:59.999Z`).getTime() > Date.now()).optional(),
  })
  .refine((input) => input.basis !== 'consent' || input.consent !== undefined, { path: ['consent'] });

async function findContact(tx: Tx, workspaceId: string, id: string) {
  const contact = await tx.contact.findUnique({ where: { workspaceId_id: { workspaceId, id } }, select: { id: true, email: true, country: true, companyId: true } });
  if (!contact) throw notFound();
  const company = contact.companyId ? await tx.company.findUnique({ where: { workspaceId_id: { workspaceId, id: contact.companyId } }, select: { domain: true } }) : null;
  return { ...contact, domain: company?.domain ?? null };
}

/** Permissions as shown, newest first, each with its policy version and consent evidence. */
async function permissionsOf(tx: Tx, workspaceId: string, contactId: string) {
  const permissions = await tx.contactPermission.findMany({ where: { workspaceId, contactId }, orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }] });
  const policies = await tx.eligibilityPolicy.findMany({ where: { workspaceId, id: { in: permissions.map((one) => one.policyId) } }, select: { id: true, version: true, jurisdiction: true } });
  const consents = await tx.consentEvidence.findMany({
    where: { workspaceId, contactId },
    select: { id: true, agreed: true, textVersion: true, agreedAt: true, method: true, proofReference: true },
  });
  return permissions.map((one) => {
    const policy = policies.find((entry) => entry.id === one.policyId)!;
    const consent = consents.find((entry) => entry.id === one.consentEvidenceId);
    return {
      id: one.id,
      channel: one.channel,
      basis: one.basis,
      jurisdiction: policy.jurisdiction,
      policyVersion: policy.version,
      evidenceRefs: one.evidenceRefs,
      consent: consent ?? null,
      decidedBy: one.decidedById,
      decidedAt: one.decidedAt,
      expiresAt: one.expiresAt,
      withdrawnAt: one.withdrawnAt,
      voidedAt: one.voidedAt,
    };
  });
}

@Injectable()
export class EligibilityService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Serialized with membership changes, reads too (G13). */
  private locked<T>(actor: Actor, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withManager(this.db, actor, workspaceId, 'outreach.approve', fn);
  }

  policies(actor: Actor, workspaceId: string) {
    const workspace = uuid(workspaceId);
    return this.locked(actor, workspace, async (tx) => ({
      items: await tx.eligibilityPolicy.findMany({ where: { workspaceId: workspace }, select: POLICY, orderBy: [{ jurisdiction: 'asc' }, { channel: 'asc' }, { version: 'desc' }] }),
    }));
  }

  /** A new version; earlier ones are kept as they were. */
  createPolicy(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return this.locked(actor, workspace, async (tx) => {
      const { reviewedOn, ...input } = parse(policyInput, body);
      const { jurisdiction, channel } = input;
      const last = await tx.eligibilityPolicy.aggregate({ where: { workspaceId: workspace, jurisdiction, channel }, _max: { version: true } });
      const policy = await tx.eligibilityPolicy.create({
        data: { ...input, reviewedOn: reviewedOn ? new Date(reviewedOn) : null, workspaceId: workspace, version: (last._max.version ?? 0) + 1, createdById: actor.id },
        select: POLICY,
      });
      await audit(tx, workspace, actor.id, 'eligibility.policy_created', 'eligibility_policy', policy.id);
      return policy;
    });
  }

  permissions(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.locked(actor, workspace, async (tx) => {
      await findContact(tx, workspace, id);
      return { items: await permissionsOf(tx, workspace, id) };
    });
  }

  permit(actor: Actor, workspaceId: string, contactId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.locked(actor, workspace, async (tx) => {
      const contact = await findContact(tx, workspace, id);
      const { channel, basis, evidenceRefs, consent, expiresOn } = parse(permissionInput, body);
      const policy = contact.country ? (await currentPolicies(tx, workspace, [contact.country])).get(contact.country) : undefined;
      if (!policy) throw new ApiError(409, 'no_policy', 'There is no policy for the country of this contact');
      if (!policy.permittedBases.includes(basis)) throw new ApiError(409, 'basis_not_permitted', 'The policy for this country does not permit that basis');
      const evidence = consent
        ? await tx.consentEvidence.create({
            data: { ...consent, agreedAt: new Date(consent.agreedAt), workspaceId: workspace, contactId: id, recordedById: actor.id },
            select: { id: true },
          })
        : null;
      const { id: permissionId } = await tx.contactPermission.create({
        data: {
          workspaceId: workspace,
          contactId: id,
          channel,
          policyId: policy.id,
          basis,
          consentEvidenceId: evidence?.id ?? null,
          evidenceRefs,
          decidedById: actor.id,
          expiresAt: expiresOn ? new Date(`${expiresOn}T23:59:59.999Z`) : null,
        },
        select: { id: true },
      });
      await audit(tx, workspace, actor.id, 'contact.permission_recorded', 'contact', id);
      return (await permissionsOf(tx, workspace, id)).find((one) => one.id === permissionId)!;
    });
  }

  withdraw(actor: Actor, workspaceId: string, contactId: string, permissionId: string) {
    const workspace = uuid(workspaceId);
    const [contact, id] = [uuid(contactId), uuid(permissionId)];
    return this.locked(actor, workspace, async (tx) => {
      const found = await tx.contactPermission.findFirst({ where: { workspaceId: workspace, contactId: contact, id }, select: { withdrawnAt: true } });
      if (!found) throw notFound();
      if (!found.withdrawnAt) {
        await tx.contactPermission.updateMany({ where: { workspaceId: workspace, id }, data: { withdrawnAt: new Date(), withdrawnById: actor.id } });
        await audit(tx, workspace, actor.id, 'contact.permission_withdrawn', 'contact', contact);
      }
      return (await permissionsOf(tx, workspace, contact)).find((one) => one.id === id)!;
    });
  }

  decision(actor: Actor, workspaceId: string, contactId: string) {
    const workspace = uuid(workspaceId);
    const id = uuid(contactId);
    return this.locked(actor, workspace, async (tx) => {
      const contact = await findContact(tx, workspace, id);
      const blocklist = await blocklistOf(() => blockedContacts(tx, this.config.suppressionKey, workspace, [{ email: contact.email, domains: [contact.domain] }]), 1);
      const [decided] = await eligibilityOf(tx, workspace, [contact], blocklist);
      return decided!;
    });
  }
}
