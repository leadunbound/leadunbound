/** P04: the eligibility decision read from what is recorded, for the screens and the CSV export. */
import type { Tx } from '@osp/database';
import { decideEligibility, type Eligibility, type EligibilityFacts } from '@osp/shared';
import { ApiError } from './http.js';

export const POLICY = { id: true, jurisdiction: true, channel: true, version: true, permittedBases: true, consentEvidenceRequired: true, legalReviewer: true, reviewedOn: true, createdById: true, createdAt: true } as const;

/** What the blocklist says of each, as `unavailable` when it cannot be checked. */
export async function blocklistOf(check: () => Promise<boolean[]>, count: number): Promise<EligibilityFacts['blocklist'][]> {
  try {
    return (await check()).map((blocked) => (blocked ? 'blocked' : 'clear'));
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return Array.from({ length: count }, () => 'unavailable' as const);
  }
}

/** The newest version of each jurisdiction's email policy. */
export async function currentPolicies(tx: Tx, workspaceId: string, jurisdictions: string[]) {
  const found = await tx.eligibilityPolicy.findMany({ where: { workspaceId, channel: 'email', jurisdiction: { in: jurisdictions } }, select: POLICY, orderBy: { version: 'asc' } });
  return new Map(found.map((policy) => [policy.jurisdiction, policy]));
}

type Subject = { id: string; email: string | null; country: string | null };

/**
 * The decision for each contact, for an Owner or Admin, given what the blocklist says of each. Read again every time,
 * so a change applies at once.
 */
export async function eligibilityOf(
  tx: Tx,
  workspaceId: string,
  contacts: Subject[],
  blocklist: EligibilityFacts['blocklist'][],
): Promise<Array<Eligibility & { jurisdiction: string | null; policyVersion: number | null }>> {
  const policies = await currentPolicies(tx, workspaceId, [...new Set(contacts.flatMap((contact) => contact.country ?? []))]);
  const permissions = await tx.contactPermission.findMany({
    where: { workspaceId, channel: 'email', contactId: { in: contacts.map((contact) => contact.id) } },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
  });
  // The one recorded last governs.
  const latest = new Map(permissions.map((permission) => [permission.contactId!, permission]));
  const now = new Date();
  return contacts.map((contact, index) => {
    const policy = contact.country ? policies.get(contact.country) : undefined;
    const permission = latest.get(contact.id);
    const decided = decideEligibility(
      {
        blocklist: blocklist[index]!,
        hasAddress: !!contact.email,
        jurisdiction: contact.country,
        policy: policy ?? null,
        permission: permission ? { ...permission, consentEvidence: permission.consentEvidenceId !== null } : null,
      },
      now,
    );
    return { ...decided, jurisdiction: contact.country, policyVersion: policy?.version ?? null };
  });
}

