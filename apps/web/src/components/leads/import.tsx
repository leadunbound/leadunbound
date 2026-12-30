'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { link } from '@/components/leads/tabs';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { api } from '@/lib/api';
import { BASES, CONTACT_FIELDS, FIELD_NAMES, csvHeaders, guessMapping, toBase64, words, type ContactField, type Delimiter, type Report } from '@/lib/leads';

/** The API's limit for a file; a larger one is refused before it is read. */
const MAX_BYTES = 5 * 1024 * 1024;
const ROWS_SHOWN = 100;
const OUTCOMES = { create: 'Will be added', existing: 'Already there: gains a processing record', blocked: 'Blocked: not imported', rejected: 'Rejected' } as const;
const COMPANY = { link: 'links an existing company', new: 'creates a company', not_linked: 'company not linked: the name exists', none: '' } as const;

interface File_ {
  content: string;
  headers: string[];
  delimiter: Delimiter;
}

/** CSV import in two steps: a dry run that writes nothing, then confirming exactly what it showed. */
export function Import() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [sources, setSources] = useState<Array<{ id: string; name: string; kind: string }>>();
  const [loadError, setLoadError] = useState('');
  const [file, setFile] = useState<File_>();
  const [mapping, setMapping] = useState<Partial<Record<ContactField, string>>>({});
  const [sourceId, setSourceId] = useState('');
  const [basis, setBasis] = useState('');
  const [collectedOn, setCollectedOn] = useState('');
  const [report, setReport] = useState<Report>();
  const [done, setDone] = useState<Report>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const held = await api<{ items: Array<{ id: string; name: string; kind: string }> }>('GET', `${base}/sources`);
      setSources(held.items.filter((source) => source.kind === 'manual'));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  if (workspace.role === 'member') return <EmptyState title="Only an owner or admin can import contacts">Ask one of them to import the file.</EmptyState>;
  if (loadError) return <ErrorState message={`Could not load sources: ${loadError}`} onRetry={() => void load()} />;
  if (!sources) return <LoadingState label="Loading sources" />;

  /** A change to anything makes the last dry run stale. */
  const stale = () => {
    setReport(undefined);
    setDone(undefined);
    setError('');
  };

  async function choose(chosen: globalThis.File | undefined) {
    stale();
    setFile(undefined);
    if (!chosen) return;
    if (chosen.size > MAX_BYTES) return setError('The file is larger than 5 MiB.');
    const bytes = new Uint8Array(await chosen.arrayBuffer());
    const { headers, delimiter } = csvHeaders(bytes);
    setFile({ content: toBase64(bytes), headers, delimiter });
    setMapping(guessMapping(headers));
  }

  async function send(confirm?: string) {
    setError('');
    setBusy(true);
    try {
      const result = await api<Report>('POST', `${base}/contacts/import`, {
        content: file!.content,
        mapping,
        delimiter: file!.delimiter,
        sourceId,
        basis,
        ...(collectedOn ? { collectedOn } : {}),
        ...(confirm ? { confirm } : {}),
      });
      if (confirm) setDone(result);
      setReport(confirm ? undefined : result);
    } catch (e) {
      setReport(undefined);
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  function dryRun(event: FormEvent) {
    event.preventDefault();
    setDone(undefined);
    void send();
  }

  const mapped = Object.keys(mapping).length > 0;
  const rows = report ? [...report.rows].sort((x, y) => Number(x.outcome === 'create') - Number(y.outcome === 'create') || x.line - y.line) : [];

  return (
    <>
      <Link href="/leads" className={link}>
        Back to contacts
      </Link>
      <h2 className="text-xl font-semibold">Import contacts</h2>
      {sources.length === 0 ? (
        <EmptyState title="There is no source to record the import under">
          Every contact records where it came from, so an import needs a manual source. Owners and admins add sources under Settings, Integrations.
        </EmptyState>
      ) : (
        <form onSubmit={dryRun} className="space-y-4">
          <Card title="File and origin">
            <Field label="CSV file" type="file" accept=".csv,text/csv" hint="Up to 5 MiB and 10,000 rows. The first line names the columns." onChange={(event) => void choose(event.target.files?.[0])} />
            <Choice
              label="Source"
              required
              value={sourceId}
              onChange={(event) => {
                stale();
                setSourceId(event.target.value);
              }}
            >
              <option value="">Choose a source</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
            </Choice>
            <Choice
              label="Legal basis"
              hint="Your choice, recorded with each contact. It does not make anyone eligible to be contacted."
              required
              value={basis}
              onChange={(event) => {
                stale();
                setBasis(event.target.value);
              }}
            >
              <option value="">Choose a basis</option>
              {BASES.map((value) => (
                <option key={value} value={value}>
                  {words(value)}
                </option>
              ))}
            </Choice>
            <Field
              label="Collected on (optional)"
              type="date"
              hint="Retention runs from this day; today if empty."
              required={false}
              value={collectedOn}
              onChange={(event) => {
                stale();
                setCollectedOn(event.target.value);
              }}
            />
          </Card>
          {file && (
            <Card title="Columns" description="Only mapped columns are read.">
              <div className="grid gap-3 sm:grid-cols-2">
                {CONTACT_FIELDS.map((field) => (
                  <Choice
                    key={field}
                    label={FIELD_NAMES[field]}
                    value={mapping[field] ?? ''}
                    onChange={(event) => {
                      stale();
                      const next = { ...mapping };
                      if (event.target.value) next[field] = event.target.value;
                      else delete next[field];
                      setMapping(next);
                    }}
                  >
                    <option value="">Not imported</option>
                    {file.headers.map((header, index) => (
                      <option key={index} value={header}>
                        {header}
                      </option>
                    ))}
                  </Choice>
                ))}
              </div>
            </Card>
          )}
          <Button type="submit" disabled={busy || !file || !mapped}>
            Dry run
          </Button>
        </form>
      )}
      <InlineError message={error} />
      {report && (
        <Card title="Dry run" description="Nothing has been saved.">
          <p role="status" className="text-sm">
            {report.summary.total} rows: {report.summary.create} to add, {report.summary.existing} already there, {report.summary.blocked} blocked, {report.summary.rejected} rejected.
          </p>
          <Table caption="Dry run rows" columns={['Line', 'Contact', 'Outcome']}>
            {rows.slice(0, ROWS_SHOWN).map((row) => (
              <Row key={row.line}>
                <Cell label="Line">{row.line}</Cell>
                <Cell label="Contact">{[row.contact.firstName, row.contact.lastName, row.contact.email].filter(Boolean).join(' ') || 'Unreadable'}</Cell>
                <Cell label="Outcome">
                  {OUTCOMES[row.outcome]}
                  {row.problems.map((problem) => `; ${problem.field ? FIELD_NAMES[problem.field as ContactField] : 'row'}: ${words(problem.problem)}`)}
                  {row.outcome === 'create' && row.company ? `; ${COMPANY[row.company]}` : ''}
                </Cell>
              </Row>
            ))}
          </Table>
          {rows.length > ROWS_SHOWN && <p className="text-sm text-muted">Showing {ROWS_SHOWN} rows, those with something to check first.</p>}
          <Button disabled={busy || report.summary.create + report.summary.existing === 0} onClick={() => void send(report.digest)}>
            Confirm import
          </Button>
        </Card>
      )}
      {done && (
        <p role="status" className="text-sm">
          Imported: {done.summary.create} added, {done.summary.existing} already there, {done.summary.blocked} blocked, {done.summary.rejected} rejected.
        </p>
      )}
    </>
  );
}
