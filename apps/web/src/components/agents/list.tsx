'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Controls } from '@/components/agents/controls';
import { Counts } from '@/components/agents/counts';
import { AgentPills, Attention, when } from '@/components/agents/status';
import { useSession } from '@/components/shell/session';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { isRunning, latestCounts, nextStep, type Agent, type AgentDetail } from '@/lib/agents';
import { api } from '@/lib/api';

const POLL_MS = 2_000;
const link = 'link-button';

export function AgentList() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}/agents`;
  const [items, setItems] = useState<AgentDetail[]>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const { items: agents } = await api<{ items: Agent[] }>('GET', base);
      // Counts and the last run come from each agent's runs.
      setItems(await Promise.all(agents.map((agent) => api<AgentDetail>('GET', `${base}/${agent.id}`))));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  const waiting = items?.some((agent) => isRunning(agent.runs)) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  if (error && !items) return <ErrorState message={`Could not load agents: ${error}`} onRetry={() => void load()} />;
  if (!items) return <LoadingState label="Loading agents" />;

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Link href="/agents/new" className="link-primary">
          New agent
        </Link>
        <Link href="/campaigns" className={link}>Campaigns</Link>
      </div>
      {items.length === 0 ? (
        <EmptyState title="No agents yet">Create your first agent. It only sources: nothing is sent.</EmptyState>
      ) : (
        <ul aria-label="Agents" className="grid items-start gap-4 lg:grid-cols-2">
          {items.map((agent) => (
            <li key={agent.id}>
              <article aria-labelledby={`agent-${agent.id}`} className="min-w-0 space-y-3 rounded-card border border-line bg-surface p-4 shadow-card sm:p-5">
                <h2 id={`agent-${agent.id}`} className="text-lg font-semibold break-words">
                  <Link href={`/agents/${agent.id}/overview`} className="hover:underline">
                    {agent.name}
                  </Link>
                </h2>
                <AgentPills agent={agent} />
                <p className="text-sm break-words">Sources: {agent.sources.map((source) => source.name).join(', ') || 'none'}</p>
                <p className="text-sm">Last run: {when(agent.runs[0]?.createdAt ?? null)}</p>
                <Counts counts={latestCounts(agent.runs)} />
                <Attention agent={agent} />
                {agent.status === 'draft' && (
                  <Link href={`/agents/new?agent=${agent.id}&step=${nextStep(agent)}`} className={link}>
                    Continue setup
                  </Link>
                )}
                <Controls agent={agent} inProgress={isRunning(agent.runs)} onChange={load} />
              </article>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
