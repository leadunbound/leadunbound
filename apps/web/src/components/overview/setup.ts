import { nextStep, type Agent } from '@/lib/agents';
import { api } from '@/lib/api';
import { onboardingSteps, type Step } from '@/lib/overview';

/** The checklist from the workspace's records. Owners and Admins only: the provider list is theirs. */
export async function readSteps(workspaceId: string, agents: Agent[]): Promise<Step[]> {
  const base = `/api/v1/workspaces/${workspaceId}`;
  const [providers, profile, icps, sources] = await Promise.all([
    api<{ items: Array<{ status: string }> }>('GET', `${base}/providers`),
    api<{ entries: unknown[] }>('GET', `${base}/business-profile`),
    api<{ items: unknown[] }>('GET', `${base}/icps`),
    api<{ items: unknown[] }>('GET', `${base}/sources`),
  ]);
  return onboardingSteps(
    { providerTested: providers.items.some((provider) => provider.status === 'connected'), knowledge: profile.entries.length, icps: icps.items.length, sources: sources.items.length, agents },
    nextStep,
  );
}
