'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChoiceCards } from '@/components/ui/choice-cards';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form, TextArea } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { sourceStatus } from '@/lib/agents';
import { api } from '@/lib/api';
import { SOURCE_CHOICES } from '@/lib/choices';
import {
  EXCLUSION_FIELDS,
  addressOfWebhook,
  canFetch,
  coverageRows,
  isExternal,
  lastRunText,
  type Coverage,
  type RegisteredSource,
  type Rule,
} from '@/lib/settings';

type Action = 'countries' | 'review' | 'exclusions' | 'fetch' | 'secret' | 'revoke' | 'delete';

const failure = (e: unknown) => (e instanceof Error ? e.message : 'Request failed');

/** The source registry and the webhook secrets of a workspace. */
export function Sources() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}/sources`;
  const [sources, setSources] = useState<RegisteredSource[]>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState<{ action: Action; source: RegisteredSource }>();
  const [kind, setKind] = useState<string>('manual');
  const [created, setCreated] = useState(0);

  const load = useCallback(async () => {
    try {
      setSources((await api<{ items: RegisteredSource[] }>('GET', base)).items);
      setLoadError('');
    } catch (e) {
      setLoadError(failure(e));
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  async function act(action: () => Promise<unknown>) {
    setActionError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      setActionError(failure(e));
    }
    await load();
  }

  function show(action: Action, source: RegisteredSource) {
    setActionError('');
    setNotice('');
    setOpen({ action, source });
  }
  const close = () => setOpen(undefined);
  /** A dialog's change succeeded: say so, close it and read the sources again. */
  async function done(message: string) {
    close();
    setNotice(message);
    await load();
  }

  return (
    <>
      <InlineError message={actionError} />
      <p role="status" className="text-sm">{notice}</p>

      {loadError ? (
        <ErrorState message={`Could not load sources: ${loadError}`} onRetry={() => void load()} />
      ) : !sources ? (
        <LoadingState label="Loading sources" />
      ) : sources.length === 0 ? (
        <EmptyState title="None connected">Add a source below. An outside source stays off until its terms are reviewed.</EmptyState>
      ) : (
        sources.map((source) => {
          const status = sourceStatus(source);
          return (
            <Card key={source.id} title={source.name} description={`${source.kind}: ${status.capability}`}>
              <dl className="space-y-1 text-sm break-words">
                {source.url && <div><dt className="inline font-medium">Address: </dt><dd className="inline">{source.url}</dd></div>}
                {isExternal(source.kind) && (
                  <>
                    <div><dt className="inline font-medium">Switched: </dt><dd className="inline">{source.enabled ? 'On' : 'Off'}</dd></div>
                    <div>
                      <dt className="inline font-medium">Terms review: </dt>
                      <dd className="inline">{source.review ? `${source.review.reviewedOn}, ${source.review.termsUrl}` : 'None recorded'}</dd>
                    </div>
                  </>
                )}
                <div><dt className="inline font-medium">State: </dt><dd className="inline">{status.setup}</dd></div>
                {canFetch(source.kind) && <div><dt className="inline font-medium">Last fetch: </dt><dd className="inline">{lastRunText(source.lastRun)}</dd></div>}
              </dl>
              <div className="flex flex-wrap gap-2">
                {isExternal(source.kind) && (
                  <>
                    <Button variant="secondary" aria-label={`Record terms review: ${source.name}`} onClick={() => show('review', source)}>Record terms review…</Button>
                    <Button
                      variant="secondary"
                      aria-label={`${source.enabled ? 'Switch off' : 'Switch on'}: ${source.name}`}
                      disabled={!source.enabled && !source.review}
                      onClick={() => void act(() => api('PATCH', `${base}/${source.id}`, { enabled: !source.enabled }))}
                    >
                      {source.enabled ? 'Switch off' : 'Switch on'}
                    </Button>
                  </>
                )}
                {canFetch(source.kind) && (
                  <Button variant="secondary" aria-label={`Fetch now: ${source.name}`} disabled={source.blockedReason !== null} onClick={() => show('fetch', source)}>Fetch now…</Button>
                )}
                {source.kind === 'webhook' && (
                  <>
                    <Button variant="secondary" aria-label={`New secret: ${source.name}`} onClick={() => show('secret', source)}>New secret…</Button>
                    <Button variant="secondary" aria-label={`Revoke secret: ${source.name}`} onClick={() => show('revoke', source)}>Revoke secret…</Button>
                  </>
                )}
                <Button variant="secondary" aria-label={`Countries: ${source.name}`} onClick={() => show('countries', source)}>Countries…</Button>
                <Button variant="secondary" aria-label={`Exclusions: ${source.name}`} onClick={() => show('exclusions', source)}>Exclusions…</Button>
                <Button variant="danger" aria-label={`Delete: ${source.name}`} onClick={() => show('delete', source)}>Delete…</Button>
              </div>
            </Card>
          );
        })
      )}

      <Card title="Add a source" description="Adding a source fetches nothing and switches nothing on.">
        <Form key={created} submit="Add source" onSubmit={async (data) => {
          await api('POST', base, { name: data.name, kind: data.kind, ...(data.url ? { url: data.url } : {}) });
          setKind('manual');
          setCreated((n) => n + 1);
          setNotice(`Added ${data.name}`);
          await load();
        }}>
          <Field label="Name" name="name" maxLength={100} />
          <ChoiceCards legend="Kind" name="kind" choices={SOURCE_CHOICES} value={kind} onChange={setKind} />
          {isExternal(kind) && (
            <Field label="Address" name="url" type="url" required={false} hint={kind === 'rss' ? 'The feed address. It cannot be changed later.' : 'Optional.'} />
          )}
        </Form>
      </Card>

      {open?.action === 'review' && (
        <Dialog open title={`Terms review: ${open.source.name}`} onClose={close}>
          <p className="text-sm">State that you read the source&apos;s access terms, licence, redistribution limits and privacy requirements. Recording this switches nothing on.</p>
          <Form submit="Record review" secondary={<Button variant="secondary" onClick={close}>Cancel</Button>}
            onSubmit={async (data) => {
              await api('PUT', `${base}/${open.source.id}/review`, { reviewedOn: data.reviewedOn, termsUrl: data.termsUrl, ...(data.notes?.trim() ? { notes: data.notes } : {}) });
              await done('Terms review recorded');
            }}>
            <Field label="Date you read the terms" name="reviewedOn" type="date" defaultValue={open.source.review?.reviewedOn} />
            <Field label="Address of the terms" name="termsUrl" type="url" defaultValue={open.source.review?.termsUrl} />
            <TextArea label="Notes (optional)" name="notes" maxLength={2000} defaultValue={open.source.review?.notes ?? ''} />
          </Form>
        </Dialog>
      )}

      {open?.action === 'fetch' && (
        <Dialog open title={`Fetch now: ${open.source.name}`} onClose={close}>
          <Form submit="Fetch" secondary={<Button variant="secondary" onClick={close}>Cancel</Button>}
            onSubmit={async (data) => {
              const body = open.source.kind === 'ted' ? { query: data.query, page: Number(data.page) } : {};
              await api('POST', `${base}/${open.source.id}/fetch`, body);
              await done('Fetch queued');
            }}>
            {open.source.kind === 'ted' ? (
              <>
                <Field label="Search query" name="query" maxLength={1000} />
                <Field label="Page" name="page" type="number" min={1} max={150} defaultValue={1} />
              </>
            ) : (
              <p className="text-sm">This reads the feed once.</p>
            )}
          </Form>
        </Dialog>
      )}

      {open?.action === 'countries' && <Countries url={`${base}/${open.source.id}`} name={open.source.name} onClose={close} />}

      {open?.action === 'secret' && <NewSecret url={`${base}/${open.source.id}/webhook-secret`} name={open.source.name} onClose={close} />}

      {open?.action === 'revoke' && (
        <Dialog open title={`Revoke secret: ${open.source.name}`} onClose={close}>
          <p className="text-sm">Events signed with the current secret are refused from now on, until you issue a new one.</p>
          <Form submit="Revoke secret" variant="danger" secondary={<Button variant="secondary" onClick={close}>Cancel</Button>}
            onSubmit={async () => {
              await api('DELETE', `${base}/${open.source.id}/webhook-secret`);
              await done('Secret revoked');
            }}>
            {null}
          </Form>
        </Dialog>
      )}

      {open?.action === 'exclusions' && <Exclusions url={`${base}/${open.source.id}`} name={open.source.name} onClose={close} />}

      {open?.action === 'delete' && (
        <Dialog open title={`Delete source: ${open.source.name}`} onClose={close}>
          <p className="text-sm">This permanently deletes the source and every signal only it reported. Signals that other sources also reported are kept, without what this source added.</p>
          <Form submit="Delete permanently" variant="danger" secondary={<Button variant="secondary" onClick={close}>Cancel</Button>}
            onSubmit={async (data) => {
              if (data.confirmation !== 'delete') throw new Error('Type delete to confirm');
              const result = await api<{ deletedSignals: number; keptSignals: number }>('DELETE', `${base}/${open.source.id}?confirmation=delete`);
              await done(`Source deleted. Signals deleted: ${result.deletedSignals}; kept: ${result.keptSignals}.`);
            }}>
            <Field label="Type delete to confirm" name="confirmation" autoComplete="off" />
          </Form>
        </Dialog>
      )}
    </>
  );
}

/** The secret exists only in this dialog; closing it discards it. */
function NewSecret({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [issued, setIssued] = useState<{ secret: string; path: string }>();
  return (
    <Dialog open title={`New secret: ${name}`} onClose={onClose}>
      {issued ? (
        <>
          <dl className="space-y-2 text-sm break-all">
            <div><dt className="font-medium">Secret, shown once</dt><dd data-testid="webhook-secret">{issued.secret}</dd></div>
            <div><dt className="font-medium">Send events to</dt><dd data-testid="webhook-address">{addressOfWebhook(window.location.origin, issued.path)}</dd></div>
          </dl>
          <p className="text-sm">Copy the secret now. It is not stored and cannot be shown again. A contact event must state a legal basis, which is not permission to contact anyone.</p>
          <Button onClick={onClose}>Done</Button>
        </>
      ) : (
        <>
          <p className="text-sm">A secret issued earlier for this source stops working at once. This screen cannot show whether one is in force.</p>
          <Form submit="Issue secret" secondary={<Button variant="secondary" onClick={onClose}>Cancel</Button>}
            onSubmit={async () => setIssued(await api<{ secret: string; path: string }>('POST', url))}>
            {null}
          </Form>
        </>
      )}
    </Dialog>
  );
}

/** Rules that keep matching records of this source out. */
function Exclusions({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [rules, setRules] = useState<Rule[]>();
  const [error, setError] = useState('');
  const [field, setField] = useState('keyword');
  const [added, setAdded] = useState(0);

  const load = useCallback(async () => {
    try {
      setRules((await api<{ exclusions: Rule[] }>('GET', url)).exclusions);
    } catch (e) {
      setError(failure(e));
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  return (
    <Dialog open title={`Exclusions: ${name}`} onClose={onClose}>
      <InlineError message={error} />
      {!rules ? (
        !error && <LoadingState label="Loading exclusions" />
      ) : rules.length === 0 ? (
        <EmptyState title="No exclusions" />
      ) : (
        <ul className="space-y-2 text-sm">
          {rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words">
                {rule.field}: {rule.value} ({rule.excludedCount} excluded)
              </span>
              <Button variant="secondary" aria-label={`Remove exclusion ${rule.value}`} onClick={() => {
                setError('');
                void api('DELETE', `${url}/exclusions/${rule.id}`).then(load, (e: unknown) => setError(failure(e)));
              }}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <Form key={added} submit="Add exclusion" secondary={<Button variant="secondary" onClick={onClose}>Close</Button>}
        onSubmit={async (data) => {
          await api('POST', `${url}/exclusions`, { field: data.field, value: data.value });
          setAdded((n) => n + 1);
          await load();
        }}>
        <Choice label="Field" name="field" value={field} onChange={(event) => setField(event.target.value)}>
          {Object.keys(EXCLUSION_FIELDS).map((option) => <option key={option} value={option}>{option}</option>)}
        </Choice>
        <Field label="Value" name="value" hint={EXCLUSION_FIELDS[field]} />
      </Form>
    </Dialog>
  );
}

const COUNTRY_COLUMNS = [
  ['country', 'Country'],
  ['records', 'Records'],
  ['type', 'Type unknown'],
  ['eventDate', 'Event date unknown'],
  ['language', 'Language unknown'],
] as const;

/** What this source holds, per country of the event. */
function Countries({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [rows, setRows] = useState<ReturnType<typeof coverageRows>>();
  const [error, setError] = useState('');

  useEffect(() => {
    void api<{ coverage: Coverage[] }>('GET', url).then(
      (source) => setRows(coverageRows(source.coverage)),
      (e: unknown) => setError(failure(e)),
    );
  }, [url]);

  return (
    <Dialog open title={`Countries: ${name}`} onClose={onClose}>
      <InlineError message={error} />
      {!rows ? (
        !error && <LoadingState label="Loading countries" />
      ) : rows.length === 0 ? (
        <EmptyState title="No records">This source holds no signals yet.</EmptyState>
      ) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Records per country">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>{COUNTRY_COLUMNS.map(([key, label]) => <th key={key} scope="col" className="py-1 pr-3 font-medium">{label}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.country} className="border-t border-line">
                  {COUNTRY_COLUMNS.map(([key]) => <td key={key} className="py-1 pr-3">{row[key]}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-sm">The percentage beside records is the share of this source; beside a field, the share of that country&apos;s records.</p>
      <Button variant="secondary" onClick={onClose}>Close</Button>
    </Dialog>
  );
}
