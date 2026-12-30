/** Logic of the agent screens, kept apart so it can be tested. The API enforces every rule shown here. */
import type { Score } from './leads.js';

export type Role = 'owner' | 'admin' | 'member';
export type AgentStatus = 'draft' | 'running' | 'paused' | 'failed';

export interface AgentSource {
  sourceId: string;
  query: string | null;
  name: string;
  kind: string;
  blockedReason: string | null;
  lastRun: { status: string; error: string | null; at: string } | null;
  lastSuccessAt: string | null;
}

export interface Run {
  id: string;
  trigger: string;
  status: string;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  fetches: Array<{ sourceId: string; status: string; error: string | null; result: unknown }>;
}

export interface Agent {
  id: string;
  name: string;
  objective: string | null;
  icp: { id: string; name: string } | null;
  status: AgentStatus;
  intervalHours: number | null;
  /** `manual only`, the next time, or nothing while a schedule is stopped. */
  nextRun: string | null;
  lastSuccessAt: string | null;
  lastError: { code: string; at: string } | null;
  blockedReason: string | null;
  sources: AgentSource[];
  campaignState: 'draft' | 'active' | 'paused' | 'completed' | 'cancelled' | null;
}

export type AgentDetail = Agent & { runs: Run[] };

/** A source as GET sources returns it, as far as these screens read it. */
export interface Source {
  id: string;
  name: string;
  kind: string;
  blockedReason: string | null;
}

const words = (code: string) => `${code.replaceAll('_', ' ')}.`;

const BLOCKED: Record<string, string> = {
  no_icp: 'The agent has no ICP. Choose one in the audience step.',
  no_sources: 'The agent has no sources. Add one first.',
  no_fetchable_source: 'None of its sources can be fetched. Only TED and RSS sources are fetched.',
  no_query: 'No source has a search query. Give the TED source one.',
  terms_review_missing: "An owner or admin has not recorded a review of this source's terms.",
  not_enabled: 'This source is not switched on.',
  no_adapter: 'Fetching from this kind of source is not available yet.',
  live_use_disabled: 'Live fetching from this kind of source is disabled until its terms and privacy review are complete.',
  no_feed_address: 'This source has no feed address.',
  daily_limit_reached: "Today's fetch limit for this workspace is reached.",
};

export const blockedText = (code: string): string => BLOCKED[code] ?? words(code);

export function sourceStatus(source: Pick<Source, 'kind' | 'blockedReason'>): { capability: string; setup: string } {
  const capability =
    source.kind === 'ted'
      ? 'Fetches TED public tender notices for a search query'
      : source.kind === 'rss'
        ? 'Reads items from its RSS or Atom feed address'
      : source.kind === 'manual'
        ? 'Holds records people enter; nothing is fetched'
        : source.kind === 'webhook'
          ? 'Receives records from your own systems; nothing is fetched'
          : 'Not fetched yet';
  return { capability, setup: source.blockedReason ? blockedText(source.blockedReason) : 'Ready' };
}

const TONES = { draft: 'neutral', running: 'info', paused: 'warning', failed: 'danger' } as const;

export const statusPill = (agent: Pick<Agent, 'status'>) => ({ tone: TONES[agent.status], label: `Run status: ${agent.status}` });

/** Why a person should look at this agent; empty when nothing is wrong. */
export function attention(agent: Agent): string[] {
  return [
    ...(agent.lastError ? [`Last run failed: ${words(agent.lastError.code)}`] : []),
    ...(agent.blockedReason ? [blockedText(agent.blockedReason)] : []),
    ...agent.sources.flatMap((source) => (source.blockedReason ? [`${source.name}: ${blockedText(source.blockedReason)}`] : [])),
  ];
}

export interface Action {
  allowed: boolean;
  why: string | null;
}

const action = (why: string | null): Action => ({ allowed: why === null, why });

/** Run and resume are for owners and admins; anyone may pause. */
export function actionsFor(agent: Agent, role: Role, inProgress: boolean): { run: Action; pause: Action; resume: Action } {
  const refused = role === 'member' ? 'Only an owner or admin can run or resume an agent.' : null;
  const blocked = agent.blockedReason ? blockedText(agent.blockedReason) : null;
  const stopped = agent.status === 'paused' || agent.status === 'failed';
  return {
    run: action(refused ?? (stopped ? 'Resume the agent instead.' : inProgress ? 'A run is already in progress.' : blocked)),
    pause: action(agent.status === 'running' ? null : 'Only a running agent can be paused.'),
    resume: action(refused ?? (stopped ? blocked : 'Only a paused or failed agent can be resumed.')),
  };
}

export function editRefusal(agent: Pick<Agent, 'status'>, role: Role): string | null {
  if (agent.status === 'running') return 'Pause the agent to change it.';
  return agent.status !== 'draft' && role === 'member' ? 'Only an owner or admin can change an agent that has run.' : null;
}

export const STAGES = ['received', 'recorded', 'known', 'skipped', 'excluded'] as const;
export type Counts = Record<(typeof STAGES)[number], number>;
export const STAGE_LABELS: Record<keyof Counts, string> = {
  received: 'Read from sources',
  recorded: 'New signals',
  known: 'Already recorded',
  skipped: 'Not usable',
  excluded: 'Excluded by a rule',
};

/** The newest run that reported counts. Null rather than zeros when none has. */
export function latestCounts(runs: readonly Run[]): Counts | null {
  for (const run of runs) {
    const results = run.fetches.flatMap((fetch) => (fetch.result && typeof fetch.result === 'object' ? [fetch.result as Partial<Counts>] : []));
    if (results.length) return Object.fromEntries(STAGES.map((stage) => [stage, results.reduce((sum, result) => sum + (result[stage] ?? 0), 0)])) as Counts;
  }
  return null;
}

export const isRunning = (runs: readonly Run[]): boolean => runs.some((run) => run.status === 'queued' || run.status === 'running');

/** The wizard step a draft continues at. */
export const nextStep = (agent: Pick<Agent, 'sources' | 'icp'>): 1 | 2 | 3 => (!agent.sources.length ? 1 : !agent.icp ? 2 : 3);

export const REASONS = ['role', 'industry', 'location', 'company_size', 'other'] as const;
export type Reason = (typeof REASONS)[number];
export const reasonText = (reason: string) => reason.replaceAll('_', ' ');

export interface Proposed {
  baseVersion: number;
  exclusions: { titles: string[]; countries: string[] };
  nothingRecorded: string[];
}

/** What stays ticked of the proposed exclusions; null when nothing does. */
export function chosenExclusions(proposal: Proposed, unticked: ReadonlySet<string>): Proposed['exclusions'] | null {
  const keep = (field: 'titles' | 'countries') => proposal.exclusions[field].filter((value) => !unticked.has(`${field}\n${value}`));
  const chosen = { titles: keep('titles'), countries: keep('countries') };
  return chosen.titles.length || chosen.countries.length ? chosen : null;
}

export interface Lead {
  leadId: string;
  contact: { firstName: string | null; lastName: string | null; jobTitle: string | null; verification: string };
  company: { id: string; name: string; country: string | null } | null;
  icp: { outcome: 'match' | 'no_match' | 'unknown'; reasons: unknown[] };
  evidence: {
    processing: Array<{ basis: string; origin: string; sourceId: string | null; collectedAt: string }>;
    signals: Array<{ id: string; title: string; url: string; type: string | null; datedAt: string; identity: string }>;
  };
  eligibility: 'unknown';
  score: Score;
  feedback: { verdict: 'accept' | 'reject'; reason: Reason | null; identity: 'confirmed' | 'unconfirmed' | null } | null;
}

export interface Preview {
  id: string;
  agentId: string;
  createdAt: string;
  icp: { id: string; name: string; version: number };
  results: Lead[];
  proposal: Proposed | null;
}

/** The detail routes. Kept here, not in a client module: the server route reads it too. */
export const TABS = { overview: 'Overview', campaign: 'Campaign', leads: 'Leads', sources: 'Sources and ICP', activity: 'Activity', settings: 'Settings' } as const;
export type Tab = keyof typeof TABS;
