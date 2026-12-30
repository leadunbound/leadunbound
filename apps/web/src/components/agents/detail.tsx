'use client';

import { Outreach } from '@/components/agents/campaign';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Audience } from '@/components/agents/audience';
import { Controls } from '@/components/agents/controls';
import { Counts } from '@/components/agents/counts';
import { Sample } from '@/components/agents/sample';
import { SourceForm } from '@/components/agents/source-form';
import { AgentPills, Attention, nextRunText, when } from '@/components/agents/status';
import { useSession } from '@/components/shell/session';
import { Card } from '@/components/ui/card';
import { Tabs } from '@/components/ui/tabs';
import { Field, Form, TextArea } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { TABS, blockedText, editRefusal, isRunning, latestCounts, nextStep, sourceStatus, type AgentDetail, type Tab } from '@/lib/agents';
import { api } from '@/lib/api';

const POLL_MS = 2_000;

export function AgentScreen({ agentId, tab }: { agentId: string; tab: Tab }) {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/agents/${encodeURIComponent(agentId)}`;
  const [agent, setAgent] = useState<AgentDetail>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setAgent(await api<AgentDetail>('GET', url));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  const waiting = agent ? isRunning(agent.runs) : false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  if (error && !agent) return <ErrorState message={`Could not load the agent: ${error}`} onRetry={() => void load()} />;
  if (!agent) return <LoadingState label="Loading the agent" />;

  return (
    <>
      <h2 className="text-xl font-semibold break-words">{agent.name}</h2>
      <AgentPills agent={agent} />
      <Tabs
        label="Agent sections"
        items={(Object.keys(TABS) as Tab[]).map((key) => ({ href: `/agents/${agent.id}/${key}`, label: TABS[key], current: key === tab }))}
      />
      {tab === 'campaign' && <Outreach agent={agent} />}
      {tab === 'overview' && <Overview agent={agent} onChange={load} />}
      {tab === 'leads' && <Sample agent={agent} />}
      {tab === 'sources' && <Sources agent={agent} onChange={load} />}
      {tab === 'activity' && <Activity agent={agent} />}
      {tab === 'settings' && <Settings agent={agent} onChange={load} />}
    </>
  );
}

function Overview({ agent, onChange }: { agent: AgentDetail; onChange: () => Promise<void> }) {
  return (
    <>
      <Card title="Status">
        {agent.objective && <p className="text-sm break-words">{agent.objective}</p>}
        <p className="text-sm break-words">ICP: {agent.icp?.name ?? 'none chosen'}</p>
        <p className="text-sm">
          Last successful run: {when(agent.lastSuccessAt)}. Next run: {nextRunText(agent.nextRun)}.
        </p>
        <Attention agent={agent} />
        {agent.status === 'draft' && (
          <Link href={`/agents/new?agent=${agent.id}&step=${nextStep(agent)}`} className="text-sm underline">
            Continue setup
          </Link>
        )}
        <Controls agent={agent} inProgress={isRunning(agent.runs)} onChange={onChange} />
      </Card>
      <Card title="Funnel" description="From the last run that read from a source. Campaign activity is separate.">
        {agent.runs.length === 0 ? <EmptyState title="No runs yet" /> : <Counts counts={latestCounts(agent.runs)} />}
      </Card>
    </>
  );
}

function Sources({ agent, onChange }: { agent: AgentDetail; onChange: () => Promise<void> }) {
  const { workspace } = useSession();
  const refusal = editRefusal(agent, workspace.role);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <Card title="Sources">
        {refusal ? (
          <>
            <p className="text-sm text-muted">{refusal}</p>
            {agent.sources.length === 0 ? (
              <EmptyState title="No sources">Add a source once the agent can be changed.</EmptyState>
            ) : (
              <ul aria-label="Agent sources" className="space-y-2 text-sm">
                {agent.sources.map((source) => (
                  <li key={source.sourceId} className="break-words">
                    <span className="font-medium">{source.name}</span>: {source.query ? `query "${source.query}". ` : ''}
                    {source.blockedReason ? blockedText(source.blockedReason) : sourceStatus(source).capability}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <SourceForm
              agent={agent}
              submit="Save sources"
              onSave={async (input) => {
                setSaved(false);
                await api('PATCH', `/api/v1/workspaces/${workspace.id}/agents/${agent.id}`, input);
                await onChange();
                setSaved(true);
              }}
            />
            {saved && (
              <p role="status" className="text-sm">
                Saved.
              </p>
            )}
          </>
        )}
      </Card>
      <Card title="Audience">
        <Audience agent={agent} refusal={refusal} onChange={onChange} />
      </Card>
    </>
  );
}

function Activity({ agent }: { agent: AgentDetail }) {
  const nameOf = (sourceId: string) => agent.sources.find((source) => source.sourceId === sourceId)?.name ?? 'A source no longer on this agent';
  return (
    <Card title="Runs" description="The last twenty runs.">
      {agent.runs.length === 0 ? (
        <EmptyState title="No activity">Nothing has run yet.</EmptyState>
      ) : (
        <ul aria-label="Runs" className="space-y-3 text-sm">
          {agent.runs.map((run) => (
            <li key={run.id} className="space-y-1 rounded-control border border-line p-3">
              <p className="font-medium">
                {when(run.createdAt)}: {run.status} ({run.trigger})
              </p>
              {run.error && <p className="break-words text-danger">{blockedText(run.error)}</p>}
              <ul className="list-disc pl-5">
                {run.fetches.map((fetch, index) => (
                  <li key={index} className="break-words">
                    {nameOf(fetch.sourceId)}: {fetch.status}
                    {fetch.error ? `, ${blockedText(fetch.error)}` : ''}
                  </li>
                ))}
              </ul>
              <Counts counts={latestCounts([run])} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Settings({ agent, onChange }: { agent: AgentDetail; onChange: () => Promise<void> }) {
  const { workspace } = useSession();
  const refusal = editRefusal(agent, workspace.role);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <Card title="Settings">
        {refusal ? (
          <p className="text-sm text-muted">{refusal}</p>
        ) : (
          <Form
            submit="Save settings"
            onSubmit={async (data) => {
              setSaved(false);
              await api('PATCH', `/api/v1/workspaces/${workspace.id}/agents/${agent.id}`, {
                name: data.name,
                objective: data.objective?.trim() || null,
                intervalHours: data.intervalHours ? Number(data.intervalHours) : null,
              });
              await onChange();
              setSaved(true);
            }}
          >
            <Field label="Name" name="name" defaultValue={agent.name} maxLength={100} />
            <TextArea label="Objective (optional)" name="objective" defaultValue={agent.objective ?? ''} maxLength={1000} />
            <Field label="Run every (hours)" hint="1 to 168. Leave empty to run by hand only." name="intervalHours" type="number" min={1} max={168} defaultValue={agent.intervalHours ?? ''} required={false} />
          </Form>
        )}
        {saved && (
          <p role="status" className="text-sm">
            Saved.
          </p>
        )}
      </Card>
      <Card title="Pause and resume">
        <Controls agent={agent} inProgress={isRunning(agent.runs)} onChange={onChange} />
        <p className="text-sm text-muted">Budgets and deleting an agent are not available.</p>
      </Card>
    </>
  );
}
