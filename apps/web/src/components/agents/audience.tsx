'use client';

import { useCallback, useEffect, useState } from 'react';
import { IcpCard } from '@/components/knowledge/icp-card';
import { IcpEditor } from '@/components/knowledge/icp-editor';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { useDraft } from '@/components/ui/draft';
import { Choice } from '@/components/ui/form';
import { ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import type { Agent } from '@/lib/agents';
import { api } from '@/lib/api';
import { emptyCriteria, isPending, type Icp } from '@/lib/knowledge';

const POLL_MS = 1_000;

/** The agent's ICP: choose one or write one. Editing and suggestions are those of the knowledge screen. */
export function Audience({ agent, refusal, onChange }: { agent: Agent; refusal: string | null; onChange: () => Promise<void> }) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [items, setItems] = useState<Icp[]>();
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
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

  const use = async (icpId: string | null) => {
    await api('PATCH', `${base}/agents/${agent.id}`, { icpId });
    await onChange();
  };

  if (error && !items) return <ErrorState message={`Could not load ICPs: ${error}`} onRetry={() => void load()} />;
  if (!items) return <LoadingState label="Loading ICPs" />;
  const chosen = items.find((icp) => icp.id === agent.icp?.id);

  return (
    <div className="space-y-3">
      {refusal && <p className="text-sm text-muted">{refusal}</p>}
      <Choice
        label="ICP for this agent"
        hint={chosen ? 'Saved as soon as you choose.' : 'Choose an ICP or write one. Without it the agent cannot run or show a sample.'}
        value={agent.icp?.id ?? ''}
        disabled={refusal !== null}
        onChange={(event) => {
          setSaveError('');
          use(event.target.value || null).catch((e: unknown) => setSaveError(e instanceof Error ? e.message : 'Request failed'));
        }}
      >
        <option value="">None chosen</option>
        {items.map((icp) => (
          <option key={icp.id} value={icp.id}>
            {icp.name}
          </option>
        ))}
      </Choice>
      <InlineError message={saveError} />
      {creating ? (
        <IcpEditor
          label="New ICP"
          name=""
          criteria={emptyCriteria()}
          draft="icp-new"
          onSave={async (name, criteria) => {
            const created = await api<{ id: string }>('POST', `${base}/icps`, { name, criteria });
            setCreating(false);
            await load();
            await use(created.id);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : (
        refusal === null && (
          <Button variant="secondary" onClick={() => setCreating(true)}>
            New ICP
          </Button>
        )
      )}
      {workspace.role === 'member' && <p className="text-sm text-muted">Only owners and admins can ask for AI suggestions. You can add and edit ICPs by hand.</p>}
      {chosen && <IcpCard key={chosen.id} base={base} manage={workspace.role !== 'member'} icp={chosen} onChange={load} />}
    </div>
  );
}
