'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { LeadTabs, link } from '@/components/leads/tabs';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { ApiError, api } from '@/lib/api';
import { addresses, eligibilityText, filterContacts, personName, scoreText, words, type CompanyDetail, type Contact } from '@/lib/leads';

const COLUMNS = ['Company', 'Signal', 'Score', 'Verification', 'Eligibility'] as const;
const COLUMNS_KEY = 'leads.hiddenColumns';

interface Page {
  items: Contact[];
  nextCursor: string | null;
}

export function Contacts() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const manage = workspace.role !== 'member';
  const [page, setPage] = useState<Page>();
  const [companies, setCompanies] = useState<ReadonlyMap<string, CompanyDetail>>(new Map());
  const [lists, setLists] = useState<Array<{ id: string; name: string; members: number }>>([]);
  const [listId, setListId] = useState('');
  const [q, setQ] = useState('');
  const [verification, setVerification] = useState('');
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  /** The companies of these contacts, for their names and signals. Each is read once. */
  const addCompanies = useCallback(
    async (contacts: Contact[]) => {
      const ids = [...new Set(contacts.flatMap((contact) => contact.companyId ?? []))];
      const found = await Promise.all(ids.map((id) => api<CompanyDetail>('GET', `${base}/companies/${id}`)));
      setCompanies((held) => new Map([...held, ...found.map((company) => [company.id, company] as const)]));
    },
    [base],
  );
  const read = useCallback(
    (cursor?: string) => api<Page>('GET', `${base}/contacts?limit=50${listId ? `&listId=${listId}` : ''}${cursor ? `&cursor=${cursor}` : ''}`),
    [base, listId],
  );
  const load = useCallback(async () => {
    setError('');
    try {
      const next = await read();
      await addCompanies(next.items);
      setPage(next);
      setLists((await api<{ items: Array<{ id: string; name: string; members: number }> }>('GET', `${base}/lists`)).items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, read, addCompanies]);
  useEffect(() => {
    setPage(undefined);
    setSelected(new Set());
    void load();
  }, [load]);
  useEffect(() => {
    try {
      setHidden(new Set((window.localStorage.getItem(COLUMNS_KEY) ?? '').split(',').filter(Boolean)));
    } catch {
      // All columns are shown.
    }
  }, []);

  async function run(action: () => Promise<void>) {
    setActionError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  if (error && !page) return <ErrorState message={`Could not load contacts: ${error}`} onRetry={() => void load()} />;

  const names = new Map([...companies].map(([id, company]) => [id, company.name]));
  const shown = page ? filterContacts(page.items, names, { q, verification }) : [];
  const chosen = shown.filter((contact) => selected.has(contact.id));
  const shows = (column: string) => !hidden.has(column);
  const columns = ['Select', 'Person', ...COLUMNS.filter(shows)];
  const verifications = [...new Set(page?.items.map((contact) => contact.verification))];

  const toggleColumn = (column: string) => {
    const next = new Set(hidden);
    if (next.has(column)) next.delete(column);
    else next.add(column);
    setHidden(next);
    try {
      window.localStorage.setItem(COLUMNS_KEY, [...next].join(','));
    } catch {
      // The choice lasts for this page only.
    }
  };

  const addToList = (target: string) =>
    run(async () => {
      for (const contact of chosen) await api('PUT', `${base}/lists/${target}/members/${contact.id}`);
      setNotice(`Added ${chosen.length} to the list.`);
      await load();
    });

  const suppress = () =>
    run(async () => {
      setConfirming(false);
      const { emails, without } = addresses(chosen);
      let added = 0;
      try {
        for (const value of emails) {
          await api('POST', `${base}/suppressions`, { kind: 'email', value });
          added++;
        }
      } catch (e) {
        // Writes are rate limited, so a large selection can stop part way.
        const why = e instanceof ApiError && e.status === 429 ? 'Too many requests; try the rest in a minute.' : e instanceof Error ? e.message : 'Request failed';
        throw new Error(`Added ${added} of ${emails.length} addresses to the blocklist, then stopped. ${why}`, { cause: e });
      }
      setNotice(`Added ${added} ${added === 1 ? 'address' : 'addresses'} to the blocklist.${without ? ` ${without} selected without an address.` : ''}`);
      setSelected(new Set());
    });

  const exportAll = () =>
    run(async () => {
      const response = await fetch(`${base}/contacts/export`);
      if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? 'The export failed');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'contacts.csv';
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice('Export downloaded. Its eligibility column marks blocked contacts.');
    });

  return (
    <>
      <LeadTabs current="contacts" />
      <div className="flex flex-wrap items-center gap-2">
        {manage ? (
          <>
            <Link href="/leads/import" className={link}>
              Import CSV
            </Link>
            <Button variant="secondary" disabled={busy || !page?.items.length} onClick={() => void exportAll()}>
              Export all contacts (CSV)
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted">Only an owner or admin can import or export contacts.</p>
        )}
      </div>

      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="sr-only">Filter contacts</legend>
        <Field label="Search" type="search" hint="Name, address, job title or company" value={q} onChange={(event) => setQ(event.target.value)} required={false} />
        <Choice label="Verification" value={verification} onChange={(event) => setVerification(event.target.value)}>
          <option value="">Any</option>
          {verifications.map((value) => (
            <option key={value} value={value}>
              {words(value)}
            </option>
          ))}
        </Choice>
        <Choice label="List" value={listId} onChange={(event) => setListId(event.target.value)}>
          <option value="">All contacts</option>
          {lists.map((list) => (
            <option key={list.id} value={list.id}>
              {list.name} ({list.members})
            </option>
          ))}
        </Choice>
      </fieldset>
      <details className="text-sm">
        <summary className="min-h-6 cursor-pointer font-medium">Columns</summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {COLUMNS.map((column) => (
            <label key={column} className="flex items-center gap-2">
              <input type="checkbox" className="size-6" checked={shows(column)} onChange={() => toggleColumn(column)} />
              {column}
            </label>
          ))}
        </div>
      </details>

      <InlineError message={actionError} />
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}

      {!page ? (
        <LoadingState label="Loading contacts" />
      ) : page.items.length === 0 ? (
        <EmptyState title={listId ? 'This list is empty' : 'No contacts yet'}>Contacts come from a CSV import or your own systems. Addresses are never guessed.</EmptyState>
      ) : (
        <>
          {chosen.length > 0 && (
            <section aria-label="Selected contacts" className="space-y-2 rounded-control border border-info p-3 text-sm">
              <p className="font-medium">{chosen.length} selected</p>
              <div className="flex flex-wrap items-end gap-2">
                {lists.length > 0 && (
                  <Choice label="Add to list" value="" disabled={busy} onChange={(event) => void addToList(event.target.value)}>
                    <option value="">Choose a list</option>
                    {lists.map((list) => (
                      <option key={list.id} value={list.id}>
                        {list.name}
                      </option>
                    ))}
                  </Choice>
                )}
                <Button variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>
                  Add to blocklist
                </Button>
              </div>
              <Form
                submit="Create list and add"
                onSubmit={async (data) => {
                  const list = await api<{ id: string }>('POST', `${base}/lists`, { name: data.listName });
                  await addToList(list.id);
                }}
              >
                <Field label="New list name" name="listName" maxLength={100} />
              </Form>
            </section>
          )}
          {shown.length === 0 ? (
            <EmptyState title="No contact matches">Filters apply to the {page.items.length} contacts loaded.</EmptyState>
          ) : (
            <Table caption="Contacts" columns={columns}>
              {shown.map((contact) => {
                const company = contact.companyId ? companies.get(contact.companyId) : undefined;
                const person = personName(contact);
                return (
                  <Row key={contact.id}>
                    <Cell label="Select">
                      <input
                        type="checkbox"
                        className="size-6"
                        aria-label={`Select ${person}`}
                        checked={selected.has(contact.id)}
                        onChange={(event) => {
                          const next = new Set(selected);
                          if (event.target.checked) next.add(contact.id);
                          else next.delete(contact.id);
                          setSelected(next);
                        }}
                      />
                    </Cell>
                    <Cell label="Person">
                      <Link href={`/leads/${contact.id}`} className="font-medium underline">
                        {person}
                      </Link>
                      <span className="block break-words text-muted">{contact.jobTitle ?? 'Job title unknown'}</span>
                    </Cell>
                    {shows('Company') && (
                      <Cell label="Company">
                        {company ? (
                          <Link href={`/leads/companies/${company.id}`} className="underline">
                            {company.name}
                          </Link>
                        ) : (
                          'Unknown'
                        )}
                      </Cell>
                    )}
                    {shows('Signal') && <Cell label="Signal">{company?.signals.length ? `${company.signals[0]!.title}${company.signals.length > 1 ? ` (+${company.signals.length - 1})` : ''}` : 'None'}</Cell>}
                    {shows('Score') && <Cell label="Score">{workspace.role === 'member' ? 'Not shown' : scoreText(contact.score)}</Cell>}
                    {shows('Verification') && <Cell label="Verification">{words(contact.verification)}</Cell>}
                    {shows('Eligibility') && <Cell label="Eligibility">{eligibilityText(contact.eligibility)}</Cell>}
                  </Row>
                );
              })}
            </Table>
          )}
          {page.nextCursor && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const next = await read(page.nextCursor!);
                  await addCompanies(next.items);
                  setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
                })
              }
            >
              Load more
            </Button>
          )}
        </>
      )}

      <Dialog open={confirming} title="Add to the blocklist?" onClose={() => setConfirming(false)}>
        <p className="text-sm">
          {addresses(chosen).emails.length} of the selected addresses will be blocked from contact and from being added again. The contacts stay. Only an owner or admin can remove an entry.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" autoFocus onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy || !addresses(chosen).emails.length} onClick={() => void suppress()}>
            Add to blocklist
          </Button>
        </div>
      </Dialog>
    </>
  );
}
