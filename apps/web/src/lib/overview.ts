/** Logic of /onboarding and /dashboard, kept apart so it can be tested. Everything shown comes from the workspace's records. */

// Types only: erased when built, so the extension the root type check needs never reaches the bundler.
import type { Agent } from './agents.js';

export interface OverviewSource {
  id: string;
  name: string;
  kind: string;
  blockedReason: string | null;
  lastRun: { status: string; error: string | null; at: string } | null;
}

export interface Step {
  key: 'knowledge' | 'provider' | 'icp' | 'sources' | 'agent';
  label: string;
  done: boolean;
  optional?: true;
  detail: string;
  href: string | null;
}

export interface SetupState {
  providerTested: boolean;
  knowledge: number;
  icps: number;
  sources: number;
  agents: Agent[];
}

/** USER-FLOWS 1. A provider and sources are optional: the rest can be done by hand, and an agent is saved without a source. */
export function onboardingSteps({ providerTested, knowledge, icps, sources, agents }: SetupState, resumeAt: (agent: Agent) => number): Step[] {
  const draft = agents.find((agent) => agent.status === 'draft');
  const drafts = agents.filter((agent) => agent.status === 'draft').length;
  return [
    {
      key: 'knowledge',
      label: 'Company knowledge',
      done: knowledge > 0,
      detail: knowledge > 0 ? `Entries: ${knowledge}.` : 'Nothing is recorded yet. You can type it in; reading a website is not needed.',
      href: '/knowledge',
    },
    {
      key: 'provider',
      label: 'AI provider',
      done: providerTested,
      optional: true,
      detail: providerTested ? 'A provider has passed its test.' : 'No provider has passed its test. The other steps work without one.',
      href: '/settings/ai',
    },
    {
      key: 'icp',
      label: 'Ideal customer profile',
      done: icps > 0,
      detail: icps > 0 ? `ICPs: ${icps}.` : 'None yet. You can write one by hand; no provider is needed.',
      href: '/knowledge',
    },
    {
      key: 'sources',
      label: 'Data sources',
      done: sources > 0,
      optional: true,
      detail: sources > 0 ? `Sources: ${sources}.` : 'None yet. An agent can be saved without one, but cannot run.',
      href: '/settings/integrations',
    },
    {
      key: 'agent',
      label: 'First agent',
      done: agents.length > 0,
      detail: agents.length ? `Agents: ${agents.length}${drafts ? `, of which ${drafts} still a draft` : ''}.` : 'None yet. An agent only sources: nothing is sent.',
      href: draft ? `/agents/new?agent=${draft.id}&step=${resumeAt(draft)}` : agents.length ? '/agents' : '/agents/new',
    },
  ];
}

/** The next required step. */
export const pendingStep = (steps: Step[]): Step | undefined => steps.find((step) => !step.done && !step.optional);

/** Where the wizard opens: the first step that is neither done nor set aside. */
export const resumeStep = (steps: Step[], skipped: ReadonlySet<string>): Step | undefined => steps.find((step) => !step.done && !skipped.has(step.key));

/**
 * Progress counts the required steps, so it agrees with "ready to go". Optional steps are told apart:
 * a skipped one is not done, and does not hold the set-up back.
 */
export function setupProgress(steps: Step[], skipped: ReadonlySet<string> = new Set()) {
  const required = steps.filter((step) => !step.optional);
  const optional = steps.filter((step) => step.optional);
  const done = optional.filter((step) => step.done).length;
  const set = optional.filter((step) => !step.done && skipped.has(step.key)).length;
  return {
    done: required.filter((step) => step.done).length,
    total: required.length,
    optional: done === optional.length ? `${done} optional steps done` : `${done} of ${optional.length} optional steps done${set ? `, ${set} skipped` : ''}`,
  };
}

/** A count read from one page of a list: it says so when there are more. */
export const countText = (count: number, nextCursor: string | null): string => `${count}${nextCursor ? '+' : ''}`;

export interface ActionItem {
  key: string;
  text: string;
  /** Null where the person cannot open the record. */
  href: string | null;
}

/** Failures and blocked work. Reviews and replies arrive with later phases. */
export function actionItems<A extends Agent>(agents: A[], sources: OverviewSource[], { manage, reasons }: { manage: boolean; reasons: (agent: A) => string[] }): ActionItem[] {
  return [
    ...agents.flatMap((agent) => {
      const why = reasons(agent);
      return why.length ? [{ key: agent.id, text: `${agent.name}: ${why.join(' ')}`, href: `/agents/${agent.id}/overview` }] : [];
    }),
    ...sources
      .filter((source) => source.lastRun?.status === 'failed')
      .map((source) => ({
        key: source.id,
        text: `${source.name}: the last fetch failed${source.lastRun?.error ? ` (${source.lastRun.error.replaceAll('_', ' ')})` : ''}.`,
        href: manage ? '/settings/integrations' : null,
      })),
  ];
}

export interface Metric {
  key: 'agents' | 'sources' | 'signals';
  label: string;
  value: number;
  total: number;
  href: string;
}

/** A figure without anything to count is left out, not shown as zero. */
export function metrics(agents: Agent[], sources: OverviewSource[], { manage, counts }: { manage: boolean; counts: { recorded: number; received: number } | null }): Metric[] {
  const all: Metric[] = [
    { key: 'agents', label: 'Agents running', value: agents.filter((agent) => agent.status === 'running').length, total: agents.length, href: '/agents' },
    // Sources are opened in settings, which members do not have.
    { key: 'sources', label: 'Sources ready', value: sources.filter((source) => !source.blockedReason).length, total: manage ? sources.length : 0, href: '/settings/integrations' },
    { key: 'signals', label: 'New signals among those read in the latest runs', value: counts?.recorded ?? 0, total: counts?.received ?? 0, href: '/signals' },
  ];
  return all.filter((metric) => metric.total > 0);
}
