'use client';

import { Outreach } from '@/components/agents/campaign';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Audience } from '@/components/agents/audience';
import { Sample } from '@/components/agents/sample';
import { SourceForm, type Objective } from '@/components/agents/source-form';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { WizardFooter } from '@/components/ui/wizard-footer';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { Stepper } from '@/components/ui/stepper';
import { editRefusal, type Agent } from '@/lib/agents';
import { api } from '@/lib/api';

/** Each step says what it needs. Communication needs a saved agent. */
const STEPS = [
  { title: 'Objective and sources', needs: 'Needs a name. Sources can be added later, but the agent cannot run without one.' },
  { title: 'Audience', needs: 'Needs a saved agent. Choose or write an ideal customer profile.' },
  { title: 'Sample', needs: 'Needs an ICP. Leads come from stored contacts.' },
  { title: 'Communication', needs: 'Choose a language, a goal, a sequence and an explicit budget.' },
  { title: 'Checklist', needs: 'Check the sender and every approved recipient before activation.' },
] as const;

export function Wizard() {
  const { workspace } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get('agent');
  // Without a saved agent there is only the first step.
  const step = id ? Math.min(5, Math.max(1, Math.floor(Number(params.get('step'))) || 1)) : 1;
  const base = `/api/v1/workspaces/${workspace.id}/agents`;
  // Opened from the guided set-up: every step keeps that, so leaving returns there.
  const guided = params.get('from') === 'onboarding';
  const from = guided ? '&from=onboarding' : '';
  const [agent, setAgent] = useState<Agent>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!id) return setAgent(undefined);
    try {
      setAgent(await api<Agent>('GET', `${base}/${encodeURIComponent(id)}`));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, id]);
  useEffect(() => void load(), [load, step]);

  const go = (agentId: string, next: number) => router.push(`/agents/new?agent=${agentId}&step=${next}${from}`);

  async function save(input: Objective) {
    if (agent) await api('PATCH', `${base}/${agent.id}`, input);
    const saved = agent ?? (await api<Agent>('POST', base, input));
    go(saved.id, 2);
  }

  if (error) return <ErrorState message={`Could not load the agent: ${error}`} onRetry={() => void load()} />;
  if (id && !agent) return <LoadingState label="Loading the agent" />;
  const refusal = agent ? editRefusal(agent, workspace.role) : null;

  // A step counts as done only when its record shows it.
  const done = [agent !== undefined, Boolean(agent?.icp), false, Boolean(agent?.campaignState), agent?.campaignState === 'active'];

  return (
    <>
      <Stepper
        label="Setup steps"
        numbered={false}
        steps={STEPS.map(({ title }, index) => {
          const number = index + 1;
          const unavailable = number > 3 && !id;
          return {
            key: title,
            label: `${number}. ${title}${unavailable ? ': not available' : ''}`,
            current: number === step,
            done: done[index]!,
            href: id ? `/agents/new?agent=${id}&step=${number}${from}` : number === 1 ? `/agents/new${guided ? '?from=onboarding' : ''}` : undefined,
            note: done[index] ? 'Done' : number === step ? 'You are here' : undefined,
          };
        })}
      />
      <section aria-labelledby="step-title" className="space-y-4">
        <div>
          <p className="text-xs font-semibold tracking-wider text-muted uppercase">Step {step} of {STEPS.length}</p>
          <h2 id="step-title" className="text-lg font-semibold break-words">
            {STEPS[step - 1]!.title}
            {agent ? `: ${agent.name}` : ''}
          </h2>
          <p className="text-sm text-muted">{STEPS[step - 1]!.needs}</p>
        </div>
        {step === 1 &&
          (refusal ? (
            <p className="text-sm">{refusal}</p>
          ) : (
            <Card title="What should this agent look for?">
              <SourceForm key={agent?.id ?? 'new'} agent={agent} draft={`objective.${agent?.id ?? 'new'}`} submit="Save and continue" onSave={save} />
            </Card>
          ))}
        {step === 2 && agent && (
          <Card title="Who is it for?">
            <Audience agent={agent} refusal={refusal} onChange={load} />
          </Card>
        )}
        {step === 3 && agent && <Sample agent={agent} />}
        {step === 5 && agent && (
          <Card title="Review your agent" description="Check what you set up. The requirements for activation are listed below.">
            <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
              <dt className="text-muted">Objective</dt>
              <dd className="break-words">{agent.objective ?? 'Not written'}</dd>
              <dt className="text-muted">Chosen sources</dt>
              <dd className="break-words">{agent.sources.length ? agent.sources.map((source) => source.name).join(', ') : 'None yet'}</dd>
              <dt className="text-muted">Customer profile</dt>
              <dd className="break-words">{agent.icp?.name ?? 'None yet'}</dd>
            </dl>
          </Card>
        )}
        {step >= 4 && agent && <Outreach key={agent.id} agent={agent} checklist={step === 5} from={from} />}

        {!agent && guided && (
          <WizardFooter note="The agent is saved when you continue. What you typed stays in this tab.">
            <Link href="/onboarding?step=agent" className="link-button">
              Back to setup
            </Link>
          </WizardFooter>
        )}
        {agent && (
          <WizardFooter
            note={
              step === 2 && !agent.icp
                ? 'Choose an ICP to continue.'
                : step === 3
                  ? 'The agent is saved for sourcing only. Nothing is activated or sent.'
                  : 'Your draft is saved at each step.'
            }
          >
            {step > 1 && (
              <Link href={`/agents/new?agent=${agent.id}&step=${step - 1}${from}`} className="link-button">
                Back
              </Link>
            )}
            <Link href={guided ? '/onboarding?step=agent' : '/agents'} className="link-text mr-auto">
              Save and finish later
            </Link>
            {step === 2 && (
              <Button disabled={!agent.icp} onClick={() => go(agent.id, 3)}>
                Continue to sample
              </Button>
            )}
            {step === 3 && (
              <>
                <Button variant="secondary" onClick={() => router.push(guided ? '/onboarding?step=done' : `/agents/${agent.id}/overview`)}>
                  Finish: sourcing only
                </Button>
                <Button onClick={() => go(agent.id, 4)}>Set up communication</Button>
              </>
            )}
          </WizardFooter>
        )}
      </section>
    </>
  );
}
