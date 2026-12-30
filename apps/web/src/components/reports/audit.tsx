'use client';

import { useCallback, useEffect, useState } from 'react';
import { when } from '@/components/agents/status';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { eventLabel, recordLabel } from '@/lib/activity';
import { api } from '@/lib/api';

interface Item { id: string; createdAt: string; action: string; actorUserId: string | null; targetType: string; targetId: string }
interface Page { items: Item[]; next: string | null }

export function Audit() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [page, setPage] = useState<Page>();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState('');
  const query = (extra: Record<string, string> = {}) => {
    const set = new URLSearchParams(Object.entries({ ...period, ...extra }).filter(([, value]) => value));
    return set.size ? `?${set}` : '';
  };
  const load = useCallback(async (after?: Page) => {
    try {
      const next = await api<Page>('GET', `${base}/audit${query(after?.next ? { before: after.next } : {})}`);
      setPage({ items: [...(after?.items ?? []), ...next.items], next: next.next });
      setError('');
    } catch (e) {
      setPage(undefined);
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, period]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    api<{ items: { userId: string; name: string }[] }>('GET', `${base}/members`).then(
      ({ items }) => setNames(new Map(items.map((m) => [m.userId, m.name]))), () => setNames(new Map()));
  }, [base]);

  return <Card title="Audit trail" description="Every recorded action of this workspace, newest first. It holds ids, not message or contact content.">
    <div className="grid grid-cols-2 gap-2">
      <Field label="From" type="date" required={false} value={period.from} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} />
      <Field label="To" type="date" required={false} value={period.to} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} />
    </div>
    <a className="inline-flex min-h-9 items-center text-sm font-medium text-accent underline" href={`${base}/audit/export${query()}`} download>Export as CSV</a>
    {error ? <ErrorState message={`Could not load the audit trail: ${error}`} onRetry={() => void load()} /> : !page ? <LoadingState label="Loading audit trail" /> : !page.items.length ? <EmptyState title="Nothing recorded in this period" /> : <>
      <Table caption="Audit trail" columns={['When', 'Action', 'Person', 'Record']}>
        {page.items.map((item) => (
          <Row key={item.id}>
            <Cell label="When">{when(item.createdAt)}</Cell>
            <Cell label="Action">{eventLabel(item.action)}</Cell>
            <Cell label="Person">{item.actorUserId === null ? 'Not a person' : (names.get(item.actorUserId) ?? 'A former member')}</Cell>
            <Cell label="Record">{recordLabel(item.targetType)} <span className="break-all text-muted">{item.targetId}</span></Cell>
          </Row>
        ))}
      </Table>
      {page.next && <Button variant="secondary" onClick={() => void load(page)}>Load more</Button>}
    </>}
  </Card>;
}
