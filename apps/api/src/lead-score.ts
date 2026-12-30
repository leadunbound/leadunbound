/** P04: the ICP match and ADR-007 score of leads, read from what is recorded. Computed each time, never stored. */
import type { Tx } from '@osp/database';
import { matchAnyIcp, scoreLead, type IcpCriteria, type IcpSubject } from '@osp/shared';

interface LeadFacts {
  contact: { jobTitle: string | null; email: string | null };
  company: { country: string | null; facts: Array<{ field: string; value: string }> } | null;
  signals: Array<{ type: string | null; datedAt: Date }>;
}

/** What an ICP can be compared with: the contact's job title and the company's country and recorded facts. */
export function subjectOfLead(lead: LeadFacts): IcpSubject {
  const fact = (field: string) => lead.company?.facts.flatMap((one) => (one.field === field ? [one.value] : [])) ?? null;
  return {
    titles: lead.contact.jobTitle ? [lead.contact.jobTitle] : null,
    countries: lead.company?.country ? [lead.company.country] : null,
    industries: fact('industry'),
    companyTypes: fact('company_type'),
    companySizes: fact('company_size'),
  };
}

/** Every ICP of the workspace at its current version. */
export async function currentIcps(tx: Tx, workspaceId: string): Promise<Array<{ id: string; criteria: IcpCriteria }>> {
  const profiles = await tx.icpProfile.findMany({ where: { workspaceId }, select: { id: true, currentVersion: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const versions = await tx.icpVersion.findMany({ where: { workspaceId, icpId: { in: profiles.map((one) => one.id) } }, select: { icpId: true, version: true, criteria: true } });
  return profiles.map(({ id, currentVersion }) => ({ id, criteria: versions.find((one) => one.icpId === id && one.version === currentVersion)!.criteria as unknown as IcpCriteria }));
}

export function assess(lead: LeadFacts, icps: Array<{ id: string; criteria: IcpCriteria }>, now = new Date()) {
  const icp = matchAnyIcp(icps, subjectOfLead(lead));
  const score = scoreLead(
    {
      fit: icp.outcome,
      signals: lead.signals,
      // Recorded, not verified: verification and eligibility are judged elsewhere.
      recorded: { jobTitle: !!lead.contact.jobTitle, company: !!lead.company, country: !!lead.company?.country, email: !!lead.contact.email },
    },
    now,
  );
  return { icp, score };
}
