import { describe, expect, it } from 'vitest';
import {
  actionsFor,
  attention,
  blockedText,
  chosenExclusions,
  editRefusal,
  latestCounts,
  nextStep,
  sourceStatus,
  statusPill,
  type Agent,
} from '../../apps/web/src/lib/agents.js';

const agent = (more: Partial<Agent> = {}): Agent => ({
  id: 'a',
  name: 'Utilities',
  objective: null,
  icp: { id: 'i', name: 'German utilities' },
  status: 'draft',
  intervalHours: null,
  nextRun: 'manual only',
  lastSuccessAt: null,
  lastError: null,
  blockedReason: null,
  campaignState: null,
  sources: [{ sourceId: 's', query: 'water', name: 'Tenders', kind: 'ted', blockedReason: null, lastRun: null, lastSuccessAt: null }],
  ...more,
});

describe('who may do what, and why not', () => {
  it('lets owners and admins run, and says who can to a member', () => {
    for (const role of ['owner', 'admin'] as const) expect(actionsFor(agent(), role, false).run).toEqual({ allowed: true, why: null });
    const member = actionsFor(agent(), 'member', false);
    expect(member.run).toEqual({ allowed: false, why: 'Only an owner or admin can run or resume an agent.' });
    expect(member.resume.why).toBe('Only an owner or admin can run or resume an agent.');
    expect(actionsFor(agent({ status: 'running' }), 'member', false).pause).toEqual({ allowed: true, why: null });
  });

  it('says why an agent cannot run, pause or resume', () => {
    expect(actionsFor(agent({ blockedReason: 'no_icp' }), 'owner', false).run.why).toBe(blockedText('no_icp'));
    expect(actionsFor(agent({ status: 'running' }), 'owner', true).run.why).toBe('A run is already in progress.');
    expect(actionsFor(agent({ status: 'paused' }), 'owner', false).run.why).toBe('Resume the agent instead.');
    expect(actionsFor(agent(), 'owner', false).pause.why).toBe('Only a running agent can be paused.');
    expect(actionsFor(agent(), 'owner', false).resume.why).toBe('Only a paused or failed agent can be resumed.');
    expect(actionsFor(agent({ status: 'failed' }), 'admin', false).resume.allowed).toBe(true);
  });

  it('refuses changes while running, and to members once the agent has run', () => {
    expect(editRefusal(agent(), 'member')).toBeNull();
    expect(editRefusal(agent({ status: 'running' }), 'owner')).toBe('Pause the agent to change it.');
    expect(editRefusal(agent({ status: 'paused' }), 'member')).toBe('Only an owner or admin can change an agent that has run.');
    expect(editRefusal(agent({ status: 'paused' }), 'admin')).toBeNull();
  });
});

describe('status and attention', () => {
  it('names the run status with a tone', () => {
    expect(statusPill(agent())).toEqual({ tone: 'neutral', label: 'Run status: draft' });
    expect(statusPill(agent({ status: 'failed' }))).toEqual({ tone: 'danger', label: 'Run status: failed' });
  });

  it('lists the failure, what blocks a run and each blocked source', () => {
    const blocked = agent({
      blockedReason: 'live_use_disabled',
      lastError: { code: 'run_timed_out', at: '2026-12-27T10:00:00.000Z' },
      sources: [{ ...agent().sources[0]!, blockedReason: 'live_use_disabled' }],
    });
    expect(attention(blocked)).toEqual(['Last run failed: run timed out.', blockedText('live_use_disabled'), `Tenders: ${blockedText('live_use_disabled')}`]);
    expect(attention(agent())).toEqual([]);
    expect(blockedText('something_new')).toBe('something new.');
  });

  it('says what each source can do', () => {
    expect(sourceStatus({ kind: 'ted', blockedReason: null }).capability).toBe('Fetches TED public tender notices for a search query');
    expect(sourceStatus({ kind: 'manual', blockedReason: null })).toEqual({ capability: 'Holds records people enter; nothing is fetched', setup: 'Ready' });
    expect(sourceStatus({ kind: 'ted', blockedReason: 'terms_review_missing' }).setup).toBe(blockedText('terms_review_missing'));
    expect(sourceStatus({ kind: 'website', blockedReason: 'no_adapter' }).capability).toBe('Not fetched yet');
    expect(sourceStatus({ kind: 'rss', blockedReason: 'live_use_disabled' }).capability).toBe('Reads items from its RSS or Atom feed address');
  });
});

describe('runs, steps and proposals', () => {
  const run = (result: unknown) => ({ id: 'r', trigger: 'manual', status: 'succeeded', error: null, createdAt: '', startedAt: null, finishedAt: null, fetches: [{ sourceId: 's', status: 'succeeded', error: null, result }] });

  it('counts only what a finished fetch reported, each stage apart', () => {
    expect(latestCounts([])).toBeNull();
    expect(latestCounts([run(null)])).toBeNull();
    expect(latestCounts([run({ received: 5, recorded: 2, known: 1, skipped: 1, excluded: 1 })])).toEqual({ received: 5, recorded: 2, known: 1, skipped: 1, excluded: 1 });
  });

  it('continues a draft at the first step that is not done', () => {
    expect(nextStep(agent({ sources: [] }))).toBe(1);
    expect(nextStep(agent({ icp: null }))).toBe(2);
    expect(nextStep(agent())).toBe(3);
  });

  it('sends only the proposed exclusions that stay ticked', () => {
    const proposal = { baseVersion: 1, exclusions: { titles: ['Intern', 'CTO'], countries: ['FR'] }, nothingRecorded: [] };
    expect(chosenExclusions(proposal, new Set(['titles\nCTO']))).toEqual({ titles: ['Intern'], countries: ['FR'] });
    expect(chosenExclusions(proposal, new Set(['titles\nIntern', 'titles\nCTO', 'countries\nFR']))).toBeNull();
  });
});
