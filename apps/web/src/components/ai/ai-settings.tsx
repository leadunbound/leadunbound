'use client';

import { useCallback, useEffect, useState } from 'react';
import { AddProvider } from '@/components/ai/add-provider';
import { Limits } from '@/components/ai/limits';
import { ProviderCard } from '@/components/ai/provider-card';
import { Routing } from '@/components/ai/routing';
import { Runners } from '@/components/ai/runners';
import { useSession } from '@/components/shell/session';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import type { Endpoint, Provider, Route, Settings } from '@/lib/ai-settings';
import { api } from '@/lib/api';

interface Data {
  items: Provider[];
  endpoints: Endpoint[];
  localOnly: boolean;
  routes: Route[];
  settings: Settings;
}

/** The AI provider settings. In guided setup the less common choices are folded away. */
export function AiSettings({ guided = false }: { guided?: boolean }) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const manage = workspace.role !== 'member';
  const [data, setData] = useState<Data>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    if (!manage) return;
    try {
      const providers = await api<Omit<Data, 'routes' | 'settings'>>('GET', `${base}/providers`);
      const { items: routes } = await api<{ items: Route[] }>('GET', `${base}/ai/routes`);
      const settings = await api<Settings>('GET', `${base}/ai/settings`);
      setData({ ...providers, routes, settings });
      setLoadError('');
    } catch (e) {
      setData(undefined);
      setLoadError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, manage]);
  useEffect(() => {
    setData(undefined);
    void load();
  }, [load]);

  async function setLocalOnly(localOnly: boolean) {
    setActionError('');
    try {
      await api('PUT', `${base}/ai/settings`, { localOnly });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
    await load();
  }

  if (!manage) {
    return <EmptyState title="Only owners and admins manage AI providers">Ask an owner or admin of this workspace.</EmptyState>;
  }
  if (loadError) return <ErrorState message={`Could not load AI settings: ${loadError}`} onRetry={() => void load()} />;
  if (!data) return <LoadingState label="Loading AI settings" />;

  const localOnly = (
    <Card title="Local only" description="While this is on, no task is sent to a provider outside your network, including Ollama cloud models.">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="size-6" checked={data.localOnly} onChange={(event) => void setLocalOnly(event.target.checked)} />
        Use local providers only
      </label>
      <InlineError message={actionError} />
    </Card>
  );
  const providers = (
    <>
      {data.items.length === 0 && <EmptyState title="No provider configured">Add a provider below.</EmptyState>}
      {data.items.filter((provider) => provider.kind !== 'runner').map((provider) => (
        <ProviderCard key={`${workspace.id}:${provider.id}`} base={base} provider={provider} endpoints={data.endpoints}
          localOnly={data.localOnly} onChange={load} />
      ))}
      <AddProvider base={base} endpoints={data.endpoints} onAdded={load} />
    </>
  );
  const advanced = (
    <>
      <Runners key={workspace.id} base={base} onChange={load} />
      {data.items.length > 0 && (
        <Routing base={base} routes={data.routes} providers={data.items} localOnly={data.localOnly} onChange={load} />
      )}
    </>
  );
  const limits = <Limits key={workspace.id} base={base} settings={data.settings} onChange={load} />;

  if (!guided) return <>{localOnly}{limits}{providers}{advanced}</>;
  return (
    <>
      {providers}
      <details className="rounded-card border border-line bg-surface p-4">
        <summary className="text-sm font-semibold">Advanced: local only, limits, runners and routing</summary>
        <div className="mt-3 space-y-4">{localOnly}{limits}{advanced}</div>
      </details>
    </>
  );
}
