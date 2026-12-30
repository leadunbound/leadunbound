'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AgentPills, when } from '@/components/agents/status';
import { readSteps } from '@/components/overview/setup';
import { useSession } from '@/components/shell/session';
import { Card } from '@/components/ui/card';
import { Icon, type IconName } from '@/components/ui/icons';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Progress } from '@/components/ui/stepper';
import { attention, latestCounts, type Agent, type AgentDetail } from '@/lib/agents';
import { api } from '@/lib/api';
import { actionItems, countText, metrics, pendingStep, setupProgress, type Metric, type OverviewSource, type Step } from '@/lib/overview';
import { words } from '@/lib/signals';

const RECENT = 5;
/** The page sizes the review queue and the inbox are read with. */
const REVIEW_PAGE = 100;
const INBOX_PAGE = 200;
const ICONS: Record<Metric['key'], IconName> = { agents: 'agents', sources: 'settings', signals: 'discover' };

interface Recent { id: string; title: string; type: string | null; retrievedAt: string }
interface Data {
  agents: AgentDetail[];
  sources: OverviewSource[];
  signals: Recent[];
  review: { items: unknown[]; nextCursor: string | null };
  inbox: Array<{ held: boolean }>;
  steps: Step[] | undefined;
}

/** The overview, read from the workspace's own records. */
export function Overview() {
  const { workspace } = useSession();
  const manage = workspace.role !== 'member';
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const base = `/api/v1/workspaces/${workspace.id}`;
    try {
      const [list, sources, signals, review, inbox] = await Promise.all([
        api<{ items: Agent[] }>('GET', `${base}/agents`),
        api<{ items: OverviewSource[] }>('GET', `${base}/sources`),
        api<{ items: Recent[] }>('GET', `${base}/signals?limit=${RECENT}`),
        api<Data['review']>('GET', `${base}/review?limit=${REVIEW_PAGE}`),
        api<{ items: Data['inbox'] }>('GET', `${base}/inbox`),
      ]);
      // Run counts come from each agent's runs.
      const agents = await Promise.all(list.items.map((agent) => api<AgentDetail>('GET', `${base}/agents/${agent.id}`)));
      const steps = manage ? await readSteps(workspace.id, list.items) : undefined;
      setData({ agents, sources: sources.items, signals: signals.items, review, inbox: inbox.items, steps });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [workspace.id, manage]);
  useEffect(() => void load(), [load]);

  if (error) return <ErrorState message={`Could not load the overview: ${error}`} onRetry={() => void load()} />;
  if (!data) return <LoadingState label="Loading the overview" />;

  const actions = actionItems(data.agents, data.sources, { manage, reasons: attention });
  const counts = data.agents
    .map((agent) => latestCounts(agent.runs))
    .reduce<{ recorded: number; received: number } | null>(
      (sum, run) => (run ? { recorded: (sum?.recorded ?? 0) + run.recorded, received: (sum?.received ?? 0) + run.received } : sum),
      null,
    );
  const figures = metrics(data.agents, data.sources, { manage, counts });
  const next = data.steps && pendingStep(data.steps);
  const progress = data.steps && setupProgress(data.steps);
  const held = data.inbox.filter((conversation) => conversation.held).length;
  const waiting = [
    { key: 'review', href: '/review', icon: 'review' as const, value: countText(data.review.items.length, data.review.nextCursor), label: 'Leads to review' },
    { key: 'inbox', href: '/inbox', icon: 'inbox' as const, value: countText(held, data.inbox.length >= INBOX_PAGE ? 'more' : null), label: 'Replies waiting for a decision' },
  ];

  return (
    <>
      {manage &&
        (next && progress ? (
          <Card
            title="Finish setting up"
            description={`Next: ${next.label}. ${next.detail}`}
            action={
              <Link href="/onboarding" className="link-primary">
                Open the setup checklist
              </Link>
            }
          >
            <Progress done={progress.done} total={progress.total} label={`${progress.done} of ${progress.total} required setup steps done`} />
          </Card>
        ) : (
          <p className="flex flex-wrap items-center gap-x-3 text-sm">
            <span className="inline-flex items-center gap-1 text-success">
              <Icon name="check" />
              The required setup steps are done.
            </span>
            <Link href="/onboarding" className="link-text">
              Open the setup checklist
            </Link>
          </p>
        ))}

      <div className="grid gap-3 xl:grid-cols-5">
        <ul aria-label="Waiting for you" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:col-span-2 xl:grid-cols-2">
          {waiting.map((item) => (
            <li key={item.key}>
              <Tile {...item} />
            </li>
          ))}
        </ul>
        {figures.length === 0 ? (
          <div className="xl:col-span-3">
            <EmptyState title="Nothing to count yet">A figure appears once there are records behind it.</EmptyState>
          </div>
        ) : (
          <ul aria-label="Figures" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:col-span-3">
            {figures.map((figure) => (
              <li key={figure.key}>
                <Tile href={figure.href} icon={ICONS[figure.key]} value={`${figure.value} of ${figure.total}`} label={figure.label} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <nav aria-label="Quick actions" className="flex flex-wrap gap-2">
        <Link href="/agents/new" className="link-button">
          <Icon name="plus" />
          Create an agent
        </Link>
        <Link href="/leads/import" className="link-button">
          <Icon name="upload" />
          Import contacts
        </Link>
        <Link href="/review" className="link-button">
          <Icon name="review" />
          Open the review queue
        </Link>
        <Link href="/inbox" className="link-button">
          <Icon name="inbox" />
          Open the inbox
        </Link>
      </nav>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title="Needs action">
          {actions.length === 0 ? (
            <EmptyState title="Nothing is failed or blocked" />
          ) : (
            <ul aria-label="Items needing action" className="divide-y divide-line text-sm">
              {actions.map((item) => (
                <li key={item.key} className="flex gap-2 py-1 break-words">
                  <Icon name="alert" className="mt-2 shrink-0 text-warning" />
                  <span className="min-w-0">{item.href ? <Link href={item.href} className="link-text">{item.text}</Link> : item.text}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Agent health">
          {data.agents.length === 0 ? (
            <EmptyState title="No agents yet" />
          ) : (
            <ul aria-label="Agent health" className="divide-y divide-line text-sm">
              {data.agents.map((agent) => (
                <li key={agent.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
                  <Link href={`/agents/${agent.id}/overview`} className="link-text break-all">{agent.name}</Link>
                  <AgentPills agent={agent} />
                  <p className="text-muted">Last successful run: {when(agent.lastSuccessAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent signals" action={<Link href="/signals" className="link-text">Open all signals</Link>}>
          {data.signals.length === 0 ? (
            <EmptyState title="No signals yet" />
          ) : (
            <ul aria-label="Recent signals" className="divide-y divide-line text-sm">
              {data.signals.map((signal) => (
                <li key={signal.id} className="py-2 break-words first:pt-0 last:pb-0">
                  <p className="font-medium">{signal.title}</p>
                  <p className="text-muted">{signal.type ? words(signal.type) : 'Type unknown'} · Retrieved {new Date(signal.retrievedAt).toLocaleDateString()}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Activity" description="Who did what, and when.">
          <Link href="/activity" className="link-text">Open workspace activity</Link>
        </Card>
      </div>
    </>
  );
}

function Tile({ href, icon, value, label }: { href: string; icon: IconName; value: string; label: string }) {
  return (
    <Link href={href} className="block h-full rounded-card border border-line bg-surface p-3 shadow-card hover:border-control">
      <span className="flex items-center justify-between gap-2">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        <Icon name={icon} className="text-accent" />
      </span>
      <span className="block text-xs text-muted">{label}</span>
    </Link>
  );
}
