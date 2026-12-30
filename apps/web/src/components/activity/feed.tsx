'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { when } from '@/components/agents/status';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import {
  activityQuery,
  actorText,
  eventLabel,
  eventTypes,
  recordKinds,
  recordLabel,
  recordLink,
  type Activity,
  type ActivityFilters,
} from '@/lib/activity';
import { api } from '@/lib/api';

const NONE: ActivityFilters = { type: '', actorId: '', entityType: '', from: '', to: '' };
const TONES = { queued: 'neutral', running: 'info', succeeded: 'success', failed: 'danger', cancelled: 'warning' } as const;

interface Page {
  items: Activity[];
  nextCursor: string | null;
}

/** The workspace's private timeline (CR-003 B). It shows what the API returns for this person, and nothing else. */
export function ActivityFeed() {
  const { me, workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const role = workspace.role;
  const [filters, setFilters] = useState(NONE);
  const [page, setPage] = useState<Page>();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  const load = useCallback(
    async (after?: Page) => {
      const request = ++asked.current;
      setBusy(true);
      try {
        const next = await api<Page>('GET', `${base}/activity${activityQuery(filters, after?.nextCursor)}`);
        // An answer to filters that have since changed is dropped.
        if (request !== asked.current) return;
        setPage({ items: [...(after?.items ?? []), ...next.items], nextCursor: next.nextCursor });
        setError('');
      } catch (e) {
        if (request === asked.current) setError(e instanceof Error ? e.message : 'Request failed');
      } finally {
        if (request === asked.current) setBusy(false);
      }
    },
    // The role is part of the request: what was shown to a manager is read again after a demotion.
    [base, filters, role],
  );
  useEffect(() => {
    setPage(undefined);
    void load();
  }, [load]);

  useEffect(() => {
    api<{ items: Array<{ userId: string; name: string }> }>('GET', `${base}/members`).then(
      ({ items }) => setNames(new Map(items.map((member) => [member.userId, member.name]))),
      // Without the list, people other than you read as former members; the feed itself still works.
      () => setNames(new Map()),
    );
  }, [base]);

  const [report, setReport] = useState<{ total: number; truncated: boolean; counts: { type: string; count: number }[] }>();
  // A report belongs to the filters and the role it was asked with.
  useEffect(() => setReport(undefined), [filters, role]);
  const summarise = async () => {
    try {
      setReport(await api('GET', `${base}/activity/report${activityQuery(filters)}`));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  };

  const set = (name: keyof ActivityFilters, value: string) => setFilters((current) => ({ ...current, [name]: value }));
  const filtered = Object.values(filters).some(Boolean);

  return (
    <Card title="What happened" description="The last 90 days, newest first. Older records are kept but not shown here.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice label="Event" value={filters.type} onChange={(event) => set('type', event.target.value)}>
          <option value="">All events</option>
          {eventTypes(role).map((type) => <option key={type} value={type}>{eventLabel(type)}</option>)}
        </Choice>
        <Choice label="Kind of record" value={filters.entityType} onChange={(event) => set('entityType', event.target.value)}>
          <option value="">All records</option>
          {recordKinds(role).map((kind) => <option key={kind} value={kind}>{recordLabel(kind)}</option>)}
        </Choice>
        <Choice label="Person" value={filters.actorId} onChange={(event) => set('actorId', event.target.value)}>
          <option value="">Anyone</option>
          {[...names].map(([id, name]) => <option key={id} value={id}>{id === me.user.id ? 'You' : name}</option>)}
        </Choice>
        <div className="grid grid-cols-2 gap-2">
          <Field label="From" type="date" required={false} value={filters.from} onChange={(event) => set('from', event.target.value)} />
          <Field label="To" type="date" required={false} value={filters.to} onChange={(event) => set('to', event.target.value)} />
        </div>
      </div>
      {filtered && <Button variant="secondary" onClick={() => setFilters(NONE)}>Clear filters</Button>}
      <div className="flex flex-wrap items-center gap-3">
        <a className="inline-flex min-h-9 items-center text-sm font-medium text-accent underline" href={`${base}/activity/export${activityQuery(filters)}`} download>Export as CSV</a>
        <Button variant="secondary" onClick={() => void summarise()}>Count by event</Button>
      </div>
      {report && (
        <div role="status" className="text-sm">
          <p className="font-medium">{report.total} events{report.truncated ? ' or more' : ''}</p>
          <ul aria-label="Activity report">
            {report.counts.map((row) => <li key={row.type}>{eventLabel(row.type)}: {row.count}</li>)}
          </ul>
        </div>
      )}

      {error ? (
        <ErrorState message={`Could not load activity: ${error}`} onRetry={() => void load()} />
      ) : !page ? (
        <LoadingState label="Loading activity" />
      ) : page.items.length === 0 ? (
        <EmptyState title={filtered ? 'Nothing matches these filters' : 'No activity yet'} />
      ) : (
        <>
          <ol aria-label="Activity" className="divide-y divide-line">
            {page.items.map((entry) => {
              const href = recordLink(entry, role);
              const record = recordLabel(entry.entity.type);
              return (
                <li key={entry.id} className="flex flex-wrap items-center gap-x-3 py-1.5 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{eventLabel(entry.type)}</span>
                    {entry.status && <StatusPill tone={TONES[entry.status as keyof typeof TONES] ?? 'neutral'} label={entry.status} />}
                  </p>
                  <p className="break-words text-muted">
                    {actorText(entry, names, me.user.id)} · <time dateTime={entry.at}>{when(entry.at)}</time>
                  </p>
                  {entry.entity.removed ? (
                    <p className="text-muted">{record}: removed</p>
                  ) : (
                    href && (
                      <Link href={href} aria-label={`Open ${record.toLowerCase()}: ${eventLabel(entry.type)}, ${when(entry.at)}`} className="inline-flex min-h-9 items-center font-medium text-accent underline">
                        Open {record.toLowerCase()}
                      </Link>
                    )
                  )}
                </li>
              );
            })}
          </ol>
          {page.nextCursor && (
            <Button variant="secondary" disabled={busy} onClick={() => void load(page)}>
              Load more
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
