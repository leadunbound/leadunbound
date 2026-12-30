'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Policies } from '@/components/settings/policies';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { api } from '@/lib/api';
import { RETENTION_FIELDS, retentionChange, type Retention } from '@/lib/settings';

interface Entry { id: string; kind: 'email' | 'domain'; value: string | null; createdAt: string }
interface Page { items: Entry[]; nextCursor: string | null }

const failure = (e: unknown) => (e instanceof Error ? e.message : 'Request failed');
const link = 'inline-flex min-h-9 items-center text-sm font-medium text-accent underline';

/** Retention periods, the blocklist, and where export and deletion are done. */
export function Privacy() {
  return (
    <>
      <RetentionPeriods />
      <Blocklist />
      <Policies />
      <Card title="Export and deletion" description="These are done where the records are shown.">
        <ul className="text-sm">
          <li><Link href="/leads" className={link}>Export all contacts as CSV, on Leads</Link></li>
          <li>Open a contact on Leads to delete or erase that person.</li>
          <li><Link href="/settings/integrations" className={link}>Delete a source and what only it reported</Link></li>
          <li><Link href="/settings" className={link}>Delete the workspace (Owner)</Link></li>
        </ul>
      </Card>
    </>
  );
}

function RetentionPeriods() {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/retention`;
  const [current, setCurrent] = useState<Retention>();
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState<ReturnType<typeof retentionChange>>();

  const load = useCallback(async () => {
    try {
      setCurrent(await api<Retention>('GET', url));
      setLoadError('');
    } catch (e) {
      setLoadError(failure(e));
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  return (
    <Card title="Retention" description="How long records are kept. The longest allowed periods are the defaults.">
      <p role="status" className="text-sm">{notice}</p>
      {loadError ? (
        <ErrorState message={`Could not load retention: ${loadError}`} onRetry={() => void load()} />
      ) : !current ? (
        <LoadingState label="Loading retention" />
      ) : (
        <Form key={JSON.stringify(current)} submit="Save periods" onSubmit={async (data) => {
          setNotice('');
          const change = retentionChange(current, data);
          if (change.shortened.length) return setConfirming(change);
          if (!Object.keys(change.values).length) return setNotice('Nothing changed');
          setCurrent(await api<Retention>('PUT', url, change.values));
          setNotice('Retention saved');
        }}>
          {RETENTION_FIELDS.map((field) => (
            <Field key={field.name} label={field.label} name={field.name} type="number" min={1} max={field.max} step={1} defaultValue={current[field.name]} hint={`1 to ${field.max}`} />
          ))}
        </Form>
      )}

      {confirming && current && (
        <Dialog open title="Shorten retention?" onClose={() => setConfirming(undefined)}>
          <p className="text-sm">Records older than a shortened period are permanently deleted. Shortening:</p>
          <ul className="list-disc pl-5 text-sm">
            {confirming.shortened.map((field) => (
              <li key={field.name}>{field.label}: {current[field.name]} to {confirming.values[field.name]}</li>
            ))}
          </ul>
          <Form submit="Shorten and delete" variant="danger" secondary={<Button variant="secondary" onClick={() => setConfirming(undefined)}>Cancel</Button>}
            onSubmit={async (data) => {
              if (data.confirmation !== 'delete') throw new Error('Type delete to confirm');
              setCurrent(await api<Retention>('PUT', url, { ...confirming.values, confirmation: 'delete' }));
              setConfirming(undefined);
              setNotice('Retention saved');
            }}>
            <Field label="Type delete to confirm" name="confirmation" autoComplete="off" />
          </Form>
        </Dialog>
      )}
    </Card>
  );
}

function Blocklist() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}/suppressions`;
  const [entries, setEntries] = useState<Entry[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [kind, setKind] = useState('email');
  const [added, setAdded] = useState(0);
  const [removing, setRemoving] = useState<Entry>();

  const load = useCallback(async (after?: string) => {
    try {
      const page = await api<Page>('GET', after ? `${base}?cursor=${after}` : base);
      setEntries((shown) => (after ? [...(shown ?? []), ...page.items] : page.items));
      setCursor(page.nextCursor);
      setLoadError('');
    } catch (e) {
      setLoadError(failure(e));
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  return (
    <Card title="Blocklist" description="Listed addresses and domains may never be contacted. An entry left by erasure holds no address and cannot be removed.">
      <InlineError message={error} />
      {loadError ? (
        <ErrorState message={`Could not load the blocklist: ${loadError}`} onRetry={() => void load()} />
      ) : !entries ? (
        <LoadingState label="Loading the blocklist" />
      ) : entries.length === 0 ? (
        <EmptyState title="Nothing is blocked" />
      ) : (
        <>
          <Table caption="Blocklist" columns={['Entry', 'Kind', 'Added', 'Actions']}>
            {entries.map((entry) => (
              <Row key={entry.id}>
                <Cell label="Entry">{entry.value ?? 'Erased address'}</Cell>
                <Cell label="Kind">{entry.kind}</Cell>
                <Cell label="Added">{new Date(entry.createdAt).toLocaleDateString()}</Cell>
                <Cell label="Actions">
                  {entry.value === null ? <span className="text-muted">None</span> : (
                    <Button variant="secondary" aria-label={`Remove ${entry.value} from the blocklist`} onClick={() => { setError(''); setRemoving(entry); }}>Remove</Button>
                  )}
                </Cell>
              </Row>
            ))}
          </Table>
          {cursor && <Button variant="secondary" onClick={() => void load(cursor)}>Load more</Button>}
        </>
      )}
      <Form key={added} submit="Block" onSubmit={async (data) => {
        await api('POST', base, { kind: data.kind, value: data.value });
        setAdded((n) => n + 1);
        await load();
      }}>
        <Choice label="What to block" name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          <option value="email">email</option>
          <option value="domain">domain</option>
        </Choice>
        <Field label={kind === 'email' ? 'Email address' : 'Domain'} name="value" />
      </Form>

      {removing && (
        <Dialog open title="Remove from the blocklist?" onClose={() => setRemoving(undefined)}>
          <p className="text-sm break-words">{removing.value} will no longer be blocked. Removing it gives no permission to contact.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button variant="danger" onClick={() => {
              const target = removing;
              setRemoving(undefined);
              void api('DELETE', `${base}/${target.id}`).then(() => load(), (e: unknown) => setError(failure(e)));
            }}>Remove entry</Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
