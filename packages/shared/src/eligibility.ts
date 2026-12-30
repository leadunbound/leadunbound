/**
 * ELIGIBILITY.md: whether a person may be contacted, decided from records people made. Pure and deterministic.
 * Only `eligible` could ever allow sending, and nothing sends before P05. A score, a public or verified address and
 * a basis to process are not permission, so none of them is an input.
 */

export type EligibilityResult = 'eligible' | 'ineligible' | 'unknown' | 'suppressed';

export interface EligibilityFacts {
  /** `unavailable` while the blocklist cannot be checked. */
  blocklist: 'clear' | 'blocked' | 'unavailable';
  hasAddress: boolean;
  /** The recipient's country. */
  jurisdiction: string | null;
  /** The current policy for that jurisdiction and channel. */
  policy: { id: string; permittedBases: readonly string[]; consentEvidenceRequired: boolean; reviewedOn: Date | null } | null;
  /** The permission recorded last for this contact and channel. */
  permission: { policyId: string; basis: string; consentEvidence: boolean; expiresAt: Date | null; withdrawnAt: Date | null; voidedAt: Date | null } | null;
}

export interface Eligibility {
  result: EligibilityResult;
  reasons: string[];
}

export function decideEligibility(facts: EligibilityFacts, now: Date): Eligibility {
  const { blocklist, hasAddress, jurisdiction, policy, permission } = facts;
  const answer = (result: EligibilityResult, reason: string): Eligibility => ({ result, reasons: [reason] });
  const unknown = (reason: string) => answer('unknown', reason);

  // Suppression overrides everything.
  if (blocklist === 'blocked') return answer('suppressed', 'on_blocklist');
  if (blocklist === 'unavailable') return unknown('blocklist_unavailable');
  // A withdrawal stands whatever the policy now says.
  if (permission?.withdrawnAt) return answer('ineligible', 'permission_withdrawn');
  if (!hasAddress) return unknown('no_address');
  if (!jurisdiction) return unknown('no_jurisdiction');
  if (!policy) return unknown('no_policy');
  if (!policy.reviewedOn) return unknown('policy_not_reviewed');
  if (!permission) return unknown('no_permission');
  if (permission.voidedAt) return unknown('address_changed');
  if (permission.policyId !== policy.id) return unknown('permission_under_another_policy');
  if (!policy.permittedBases.includes(permission.basis)) return answer('ineligible', 'basis_not_permitted');
  if (permission.expiresAt && permission.expiresAt.getTime() <= now.getTime()) return unknown('permission_expired');
  if ((permission.basis === 'consent' || policy.consentEvidenceRequired) && !permission.consentEvidence) return unknown('consent_evidence_missing');
  return answer('eligible', 'permission_current');
}
