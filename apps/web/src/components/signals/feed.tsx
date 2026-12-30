'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Convert } from '@/components/signals/convert';
import { Dismiss } from '@/components/signals/dismiss';
import { Evidence } from '@/components/signals/evidence';
import { Filtering } from '@/components/signals/filters';
import { SignalItem } from '@/components/signals/item';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import type { IcpChoice } from '@/lib/knowledge';
import { NO_FILTERS, isFiltered, queryOf, triage, type Filters, type Signal } from '@/lib/signals';

interface Page {
  items: Signal[];
  nextCursor: string | null;
}

export function Feed() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState<Page>();
  const [sources, setSources] = useState<Array<{ id: string; name: string }>>([]);
  const [icps, setIcps] = useState<IcpChoice[]>([]);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [dismissing, setDismissing] = useState<Signal>();
  const [converting, setConverting] = useState<Signal>();
  const [evidence, setEvidence] = useState<Signal>();
  /** Only the answer to the latest request is shown. */
  const latest = useRef(0);

  const loadChoices = useCallback(async () => {
    const [found, profiles] = await Promise.all([
      api<{ items: Array<{ id: string; name: string }> }>('GET', `${base}/sources`),
      api<{ items: IcpChoice[] }>('GET', `${base}/icps`),
    ]);
    setSources(found.items);
    setIcps(profiles.items);
  }, [base]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setPage(undefined);
    setError('');
    try {
      const next = await api<Page>('GET', `${base}/signals?${queryOf(filters)}`);
      if (request === latest.current) setPage(next);
    } catch (e) {
      if (request === latest.current) setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, filters]);

  useEffect(() => void load(), [load]);
  useEffect(() => void loadChoices().catch(() => setActionError('Could not load the sources and ICPs to filter by.')), [loadChoices]);

  async function more() {
    if (!page?.nextCursor) return;
    const request = latest.current;
    setActionError('');
    try {
      const next = await api<Page>('GET', `${base}/signals?${queryOf(filters, page.nextCursor)}`);
      if (request === latest.current) setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  /** Takes the item out if the view no longer includes its state, else updates it where it is. */
  function apply(signal: Signal, changed: Partial<Signal>) {
    setPage((current) => {
      if (!current) return current;
      const state = changed.state ?? signal.state;
      const leaves = filters.state === 'converted' ? state === 'dismissed' : filters.state ? state !== filters.state : state === 'dismissed';
      return { ...current, items: leaves ? current.items.filter((item) => item.id !== signal.id) : current.items.map((item) => (item.id === signal.id ? { ...item, ...changed } : item)) };
    });
  }

  async function setState(signal: Signal, state: 'new' | 'saved') {
    setActionError('');
    setNotice('');
    try {
      apply(signal, triage(await api<Signal>('PUT', `${base}/signals/${signal.id}/state`, { state })));
      setNotice(state === 'saved' ? 'Saved.' : signal.state === 'saved' ? 'No longer saved.' : 'Restored.');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  const clear = () => setFilters({ ...NO_FILTERS, sort: filters.sort, icpId: filters.icpId });

  return (
    <>
      <p className="text-sm text-muted">Business events as their sources reported them. Nothing here is inferred by a model, and nothing here permits contacting anyone.</p>
      <Filtering filters={filters} sources={sources} icps={icps} onChange={setFilters} onClear={clear} />
      {icps.length === 0 && <p className="text-sm text-muted">With no ICP, every match is unknown. Add one under Company knowledge.</p>}
      <InlineError message={actionError} />
      <div role="status" className="text-sm">
        {notice}
      </div>

      {error && <ErrorState message={`Could not load signals: ${error}`} onRetry={() => void load()} />}
      {!error && !page && <LoadingState label="Loading signals" />}
      {page && page.items.length === 0 && !isFiltered(filters) && (
        <EmptyState title="No signals yet">Events appear here when a source reports them. Owners and admins add sources in the integration settings.</EmptyState>
      )}
      {page && page.items.length === 0 && isFiltered(filters) && (
        <EmptyState title="Nothing matches these filters">
          <Button variant="secondary" onClick={clear}>
            Clear filters
          </Button>
        </EmptyState>
      )}
      {page && page.items.length > 0 && (
        <ul className="space-y-3" aria-label="Signals">
          {page.items.map((signal) => (
            <SignalItem
              key={signal.id}
              signal={signal}
              onSave={() => void setState(signal, signal.state === 'saved' ? 'new' : 'saved')}
              onRestore={() => void setState(signal, 'new')}
              onDismiss={() => setDismissing(signal)}
              onConvert={() => setConverting(signal)}
              onEvidence={() => setEvidence(signal)}
            />
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button variant="secondary" onClick={() => void more()}>
          Load more
        </Button>
      )}

      {dismissing && (
        <Dismiss
          base={base}
          signal={dismissing}
          onClose={() => setDismissing(undefined)}
          onDismissed={(changed) => apply(dismissing, changed)}
          onIcpChanged={async () => {
            setNotice('The ICP has a new version.');
            await loadChoices();
            await load();
          }}
        />
      )}
      {converting && (
        <Convert
          base={base}
          signal={converting}
          onClose={() => setConverting(undefined)}
          onConverted={async (name) => {
            setConverting(undefined);
            setNotice(`Linked to ${name}.`);
            await load();
          }}
        />
      )}
      {evidence && (
        <Evidence
          base={base}
          signal={evidence}
          manage={workspace.role !== 'member'}
          onClose={() => setEvidence(undefined)}
          onCorrected={async () => {
            setEvidence(undefined);
            setNotice('Correction saved.');
            // The match and the order can change with it.
            await load();
          }}
        />
      )}
    </>
  );
}
