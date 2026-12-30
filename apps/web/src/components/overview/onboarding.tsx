'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AiSettings } from '@/components/ai/ai-settings';
import { Icps } from '@/components/knowledge/icps';
import { KnowledgeStep } from '@/components/knowledge/knowledge-step';
import { readSteps } from '@/components/overview/setup';
import { Sources } from '@/components/settings/sources';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState, Notice } from '@/components/ui/states';
import { Progress, Stepper } from '@/components/ui/stepper';
import { WizardFooter } from '@/components/ui/wizard-footer';
import type { Agent } from '@/lib/agents';
import { CHANGED, api } from '@/lib/api';
import { pendingStep, resumeStep, setupProgress, type Step } from '@/lib/overview';

/** Some results, such as a provider test, arrive after the request that asked for them. */
const POLL_MS = 3_000;

const WHY: Record<Step['key'], string> = {
  knowledge: 'Say what you sell. Agents and message drafts rely on it. Choose how to add it.',
  provider: 'Optional. An AI provider can suggest entries, profiles and drafts for you to check. Everything can also be done by hand.',
  icp: 'Describe who you want to reach, and who to leave out. Leads are matched against this.',
  sources: 'Say where records come from. Adding a source fetches nothing and switches nothing on.',
  agent: 'An agent collects leads for one profile. It is created as sourcing only: nothing is sent.',
};

/** Which steps this person set aside, kept in this browser only. */
const skippedKey = (workspaceId: string) => `onboarding.skipped.${workspaceId}`;
function readSkipped(workspaceId: string): ReadonlySet<string> {
  try {
    return new Set((window.localStorage.getItem(skippedKey(workspaceId)) ?? '').split(',').filter(Boolean));
  } catch {
    return new Set();
  }
}

function content(step: Step): ReactNode {
  if (step.key === 'knowledge') return <KnowledgeStep />;
  if (step.key === 'provider') return <AiSettings guided />;
  if (step.key === 'icp') return <Icps />;
  if (step.key === 'sources') {
    return (
      <>
        <Notice>
          <p>Live fetching from outside sources stays disabled until their terms and privacy review are complete. A manual list works now.</p>
        </Notice>
        <Sources />
      </>
    );
  }
  return (
    <Card title="Your first agent" description={step.detail}>
      <p className="text-sm">The agent setup has five steps of its own and saves your draft as you go.</p>
      {/* The agent wizard brings the person back here. */}
      <Link href={step.href!.startsWith('/agents/new') ? `${step.href}${step.href!.includes('?') ? '&' : '?'}from=onboarding` : step.href!} className="link-primary">
        {step.href!.startsWith('/agents/new?') ? 'Continue your draft agent' : step.done ? 'Open your agents' : 'Create your first agent'}
      </Link>
    </Card>
  );
}

/** The guided first run (SITEMAP: Owner and Admin). A step is done only when its record exists. */
export function Onboarding() {
  const { workspace } = useSession();
  const router = useRouter();
  const wanted = useSearchParams().get('step');
  const manage = workspace.role !== 'member';
  const [steps, setSteps] = useState<Step[]>();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const { items } = await api<{ items: Agent[] }>('GET', `/api/v1/workspaces/${workspace.id}/agents`);
      setSteps(await readSteps(workspace.id, items));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [workspace.id]);

  useEffect(() => {
    if (!manage) return;
    setSkipped(readSkipped(workspace.id));
    void load();
    const changed = () => void load();
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, [manage, load, workspace.id]);

  const current = steps?.find((step) => step.key === wanted);
  useEffect(() => {
    if (current?.key !== 'provider' || current.done) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [current?.key, current?.done, load]);

  // Without an address, resume where the set-up stopped; the address then stays while the step is worked on.
  useEffect(() => {
    if (steps && !current && wanted !== 'done') router.replace(`/onboarding?step=${resumeStep(steps, readSkipped(workspace.id))?.key ?? 'done'}`);
  }, [steps, current, wanted, router, workspace.id]);

  if (!manage) return <EmptyState title="Only an owner or admin can set up the workspace" />;
  if (error && !steps) return <ErrorState message={`Could not load the checklist: ${error}`} onRetry={() => void load()} />;
  if (!steps || (!current && wanted !== 'done')) return <LoadingState label="Loading the checklist" />;

  const skip = (keys: ReadonlySet<string>) => {
    setSkipped(keys);
    try {
      window.localStorage.setItem(skippedKey(workspace.id), [...keys].join(','));
    } catch {
      // Skipped for this visit only.
    }
  };
  const address = (key: string) => `/onboarding?step=${key}`;
  const index = current ? steps.indexOf(current) : steps.length;
  const previous = steps[index - 1];
  const next = steps[index + 1];
  const nextLabel = next ? `Next: ${next.label}` : 'Finish setup';
  const nextHref = address(next?.key ?? 'done');
  const progress = setupProgress(steps, skipped);
  const open = steps.filter((step) => !step.done);
  const required = pendingStep(steps);

  return (
    <>
      <div className="space-y-1">
        <Progress done={progress.done} total={progress.total} label={`${progress.done} of ${progress.total} required steps done`} />
        <p className="text-sm text-muted">{progress.optional}.</p>
      </div>
      <Stepper
        label="Setup steps"
        steps={steps.map((step) => ({
          key: step.key,
          label: step.label,
          href: address(step.key),
          current: step.key === current?.key,
          done: step.done,
          note: step.done ? 'Done' : skipped.has(step.key) ? 'Skipped' : step.optional ? 'Optional' : 'To do',
        }))}
      />

      {current ? (
        <section aria-labelledby="step-title" className="space-y-4">
          <div>
            <h2 id="step-title" className="text-lg font-semibold">
              Step {index + 1} of {steps.length}: {current.label}
            </h2>
            <p className="max-w-2xl text-sm text-muted">{WHY[current.key]}</p>
            <p role="status" className="mt-1 text-sm font-medium">
              {current.done ? `Done. ${current.detail}` : current.detail}
            </p>
          </div>
          {content(current)}
          <WizardFooter
            noteId="step-needs"
            note={current.done ? 'This step is done.' : current.optional ? 'This step is optional: you can skip it.' : 'Complete this step to continue, or skip it for now.'}
          >
            {previous && (
              <Link href={address(previous.key)} className="link-button">
                Back
              </Link>
            )}
            <Link href="/dashboard" className="link-text mr-auto">
              Finish later
            </Link>
            {!current.done && (
              <Button
                variant={current.optional ? 'primary' : 'secondary'}
                onClick={() => {
                  skip(new Set([...skipped, current.key]));
                  router.push(nextHref);
                }}
              >
                Skip for now
              </Button>
            )}
            {current.done ? (
              <Link href={nextHref} className="link-primary">
                {nextLabel}
              </Link>
            ) : (
              !current.optional && (
                <Button disabled aria-describedby="step-needs">
                  {nextLabel}
                </Button>
              )
            )}
          </WizardFooter>
        </section>
      ) : (
        <Card
          title={required ? 'Setup is not finished yet' : 'You are ready to go'}
          description={required ? 'You can finish the remaining steps at any time.' : 'The required setup is done. This does not mean an agent can run or send: each agent’s checklist shows that. Nothing has been sent.'}
        >
          {open.length > 0 && <p className="text-sm font-medium">Still open</p>}
          {open.length > 0 && (
            <ul aria-label="Steps left" className="space-y-1 text-sm">
              {open.map((step) => (
                <li key={step.key}>
                  <Link href={address(step.key)} className="link-text">
                    {step.label}
                  </Link>{' '}
                  <span className="text-muted">{[step.optional && 'optional', skipped.has(step.key) && 'skipped'].filter(Boolean).join(', ')}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/dashboard" className="link-primary">
            Go to the dashboard
          </Link>
        </Card>
      )}
    </>
  );
}
