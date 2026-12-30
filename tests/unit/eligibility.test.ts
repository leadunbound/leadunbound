import { describe, expect, it } from 'vitest';
import { decideEligibility, type EligibilityFacts } from '@osp/shared';

const NOW = new Date('2026-12-28T12:00:00Z');
const facts = (over: Partial<EligibilityFacts> = {}): EligibilityFacts => ({
  blocklist: 'clear',
  hasAddress: true,
  jurisdiction: 'DE',
  policy: { id: 'p1', permittedBases: ['consent', 'legitimate_interests'], consentEvidenceRequired: false, reviewedOn: new Date('2026-12-01') },
  permission: { policyId: 'p1', basis: 'legitimate_interests', consentEvidence: false, expiresAt: null, withdrawnAt: null, voidedAt: null },
  ...over,
});
const result = (over: Partial<EligibilityFacts> = {}) => decideEligibility(facts(over), NOW).result;
const permission = (over: object) => ({ ...facts().permission!, ...over });
const policy = (over: object) => ({ ...facts().policy!, ...over });

describe('decideEligibility', () => {
  it('is eligible only with a reviewed policy and a current permission under it', () => {
    expect(decideEligibility(facts(), NOW)).toEqual({ result: 'eligible', reasons: ['permission_current'] });
  });

  it('lets the blocklist override everything, and denies when it cannot be checked', () => {
    expect(result({ blocklist: 'blocked' })).toBe('suppressed');
    expect(result({ blocklist: 'blocked', permission: null })).toBe('suppressed');
    expect(decideEligibility(facts({ blocklist: 'unavailable' }), NOW)).toEqual({ result: 'unknown', reasons: ['blocklist_unavailable'] });
  });

  it.each([
    ['no_address', { hasAddress: false }],
    ['no_jurisdiction', { jurisdiction: null }],
    ['no_policy', { policy: null }],
    ['policy_not_reviewed', { policy: policy({ reviewedOn: null }) }],
    ['no_permission', { permission: null }],
    ['permission_under_another_policy', { permission: permission({ policyId: 'old' }) }],
    ['address_changed', { permission: permission({ voidedAt: NOW }) }],
    ['permission_expired', { permission: permission({ expiresAt: NOW }) }],
    ['consent_evidence_missing', { permission: permission({ basis: 'consent' }) }],
    ['consent_evidence_missing', { policy: policy({ consentEvidenceRequired: true }) }],
  ] as const)('is unknown: %s', (reason, over) => {
    expect(decideEligibility(facts(over), NOW)).toEqual({ result: 'unknown', reasons: [reason] });
  });

  it('is ineligible once withdrawn, whatever the policy says, and for a basis the policy does not permit', () => {
    expect(decideEligibility(facts({ policy: null, permission: permission({ withdrawnAt: NOW }) }), NOW)).toEqual({ result: 'ineligible', reasons: ['permission_withdrawn'] });
    expect(decideEligibility(facts({ permission: permission({ basis: 'contract' }) }), NOW)).toEqual({ result: 'ineligible', reasons: ['basis_not_permitted'] });
  });

  it('accepts consent with its evidence and an unexpired end date', () => {
    expect(result({ permission: permission({ basis: 'consent', consentEvidence: true, expiresAt: new Date('2027-01-01') }) })).toBe('eligible');
  });
});
