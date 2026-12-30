import { describe, expect, it } from 'vitest';
import { attention, nextStep, type Agent, type AgentDetail } from '../../apps/web/src/lib/agents.js';
import { actionItems, countText, metrics, onboardingSteps, pendingStep, resumeStep, setupProgress, type OverviewSource } from '../../apps/web/src/lib/overview.js';

const agent = (more: Partial<AgentDetail> = {}): AgentDetail => ({
  id: 'a1',
  name: 'Synthetic agent',
  objective: null,
  icp: { id: 'i1', name: 'ICP' },
  status: 'draft',
  intervalHours: null,
  nextRun: 'manual only',
  lastSuccessAt: null,
  lastError: null,
  blockedReason: null,
  campaignState: null,
  sources: [],
  runs: [],
  ...more,
});
const source = (more: Partial<OverviewSource> = {}): OverviewSource => ({ id: 's1', name: 'Synthetic source', kind: 'manual', blockedReason: null, lastRun: null, ...more });
const nothing = { providerTested: false, knowledge: 0, icps: 0, sources: 0, agents: [] as Agent[] };

describe('onboarding checklist', () => {
  it('walks knowledge, provider, ICP, sources and agent, with the provider and sources optional', () => {
    const steps = onboardingSteps(nothing, nextStep);
    expect(steps.map((step) => [step.key, step.done, step.optional ?? false])).toEqual([
      ['knowledge', false, false],
      ['provider', false, true],
      ['icp', false, false],
      ['sources', false, true],
      ['agent', false, false],
    ]);
    expect(pendingStep(steps)?.key).toBe('knowledge');
  });

  it('counts only what exists', () => {
    const steps = onboardingSteps({ providerTested: true, knowledge: 2, icps: 1, sources: 1, agents: [agent()] }, nextStep);
    expect(steps.every((step) => step.done)).toBe(true);
    expect(pendingStep(steps)).toBeUndefined();
    expect(setupProgress(steps)).toEqual({ done: 3, total: 3, optional: '2 optional steps done' });
    expect(setupProgress(onboardingSteps(nothing, nextStep))).toEqual({ done: 0, total: 3, optional: '0 of 2 optional steps done' });
  });

  it('counts required steps only, and says which optional ones were skipped', () => {
    const steps = onboardingSteps({ ...nothing, knowledge: 1, icps: 1, agents: [agent()] }, nextStep);
    expect(setupProgress(steps, new Set(['provider', 'sources']))).toEqual({ done: 3, total: 3, optional: '0 of 2 optional steps done, 2 skipped' });
  });

  it('resumes at the first step neither done nor skipped, and finishes when there is none', () => {
    const steps = onboardingSteps({ ...nothing, knowledge: 1 }, nextStep);
    expect(resumeStep(steps, new Set())?.key).toBe('provider');
    expect(resumeStep(steps, new Set(['provider']))?.key).toBe('icp');
    expect(resumeStep(steps, new Set(['provider', 'icp', 'sources', 'agent']))).toBeUndefined();
  });

  it('links the ICP step to company knowledge without sending anyone there from the wizard', () => {
    for (const agents of [[], [agent({ icp: null })]]) {
      const step = onboardingSteps({ ...nothing, agents }, nextStep).find((item) => item.key === 'icp');
      expect(step?.href).toBe('/knowledge');
      // The form is on the step itself, so the text must not send the person elsewhere.
      expect(step?.detail).not.toContain('Company knowledge');
    }
  });

  it('continues a draft where it stopped', () => {
    const draft = agent({ icp: null, sources: [{ sourceId: 's1', query: null, name: 'S', kind: 'manual', blockedReason: null, lastRun: null, lastSuccessAt: null }] });
    const steps = onboardingSteps({ ...nothing, agents: [draft] }, nextStep);
    expect(steps.find((step) => step.key === 'agent')?.href).toBe('/agents/new?agent=a1&step=2');
    expect(steps.find((step) => step.key === 'agent')?.detail).toContain('draft');
  });
});

describe('overview', () => {
  it('lists failures and blocked work, each with its record', () => {
    const items = actionItems(
      [agent({ status: 'failed', lastError: { code: 'http_error', at: '2026-12-27T10:00:00.000Z' } }), agent({ id: 'a2', name: 'Fine' })],
      [source({ lastRun: { status: 'failed', error: 'http_error', at: '2026-12-27T10:00:00.000Z' } }), source({ id: 's2' })],
      { manage: true, reasons: attention },
    );
    expect(items.map((item) => item.href)).toEqual(['/agents/a1/overview', '/settings/integrations']);
    expect(items[1]?.text).toContain('http error');
  });

  it('gives a member no link to the settings they cannot open', () => {
    const items = actionItems([], [source({ lastRun: { status: 'failed', error: null, at: '2026-12-27T10:00:00.000Z' } })], { manage: false, reasons: attention });
    expect(items[0]?.href).toBeNull();
  });

  it('gives every figure its denominator and its records', () => {
    const counted = agent({
      status: 'running',
      runs: [{ id: 'r1', trigger: 'manual', status: 'succeeded', error: null, createdAt: '', startedAt: null, finishedAt: null, fetches: [] }],
    });
    const shown = metrics([counted, agent({ id: 'a2' })], [source(), source({ id: 's2', blockedReason: 'not_enabled' })], { manage: true, counts: { recorded: 3, received: 5 } });
    expect(shown).toEqual([
      { key: 'agents', label: 'Agents running', value: 1, total: 2, href: '/agents' },
      { key: 'sources', label: 'Sources ready', value: 1, total: 2, href: '/settings/integrations' },
      { key: 'signals', label: 'New signals among those read in the latest runs', value: 3, total: 5, href: '/signals' },
    ]);
  });

  it('invents no figure where there is nothing to count', () => {
    expect(metrics([], [], { manage: true, counts: null })).toEqual([]);
    expect(metrics([], [source()], { manage: false, counts: null })).toEqual([]);
  });
});

describe('counting a paged list', () => {
  it('says when there is more than the page read', () => {
    expect(countText(3, null)).toBe('3');
    expect(countText(100, 'next')).toBe('100+');
  });
});
