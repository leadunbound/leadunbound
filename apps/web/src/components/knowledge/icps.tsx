'use client';

import { useCallback, useEffect, useState } from 'react';
import { IcpCard } from '@/components/knowledge/icp-card';
import { IcpEditor } from '@/components/knowledge/icp-editor';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useDraft } from '@/components/ui/draft';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { emptyCriteria, isPending, type Icp } from '@/lib/knowledge';

const POLL_MS = 1_000;

export function Icps() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [items, setItems] = useState<Icp[]>();
  const [error, setError] = useState('');
  const { value: creating, set: setCreating } = useDraft('icp-new-open', false);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Icp[] }>('GET', `${base}/icps`)).items);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  const waiting = items?.some((icp) => isPending(icp.proposal?.status)) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  if (error && !items) return <ErrorState message={`Could not load ICPs: ${error}`} onRetry={() => void load()} />;
  if (!items) return <LoadingState label="Loading ICPs" />;

  return (
    <>
      <Card title="Ideal customer profiles" description="Who you want to reach. Every change makes a new version; nothing changes unless a person saves or accepts it.">
        {workspace.role === 'member' && <p className="text-sm text-muted">Only owners and admins can ask for AI suggestions. You can add and edit ICPs by hand.</p>}
        {items.length === 0 && <EmptyState title="No ICP yet">Add one by hand. No AI provider is needed.</EmptyState>}
        {creating ? (
          <IcpEditor
            label="New ICP"
            name=""
            criteria={emptyCriteria()}
            draft="icp-new"
            onSave={async (name, criteria) => {
              await api('POST', `${base}/icps`, { name, criteria });
              setCreating(false);
              await load();
            }}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <Button variant="secondary" onClick={() => setCreating(true)}>
            New ICP
          </Button>
        )}
      </Card>
      {items.map((icp) => (
        <IcpCard key={icp.id} base={base} manage={workspace.role !== 'member'} icp={icp} onChange={load} />
      ))}
    </>
  );
}
