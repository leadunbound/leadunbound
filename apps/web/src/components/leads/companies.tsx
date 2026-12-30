'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CompanyFacts } from '@/components/leads/company-facts';
import { Signals } from '@/components/leads/signals';
import { LeadTabs, link } from '@/components/leads/tabs';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { api } from '@/lib/api';
import { words, type Company, type CompanyDetail } from '@/lib/leads';

interface Page {
  items: Company[];
  nextCursor: string | null;
}

export function Companies() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}/companies`;
  const [q, setQ] = useState('');
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  /** Only the answer to the latest request is shown. */
  const latest = useRef(0);

  const read = useCallback(
    (cursor?: string) => api<Page>('GET', `${base}?limit=50${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
    [base, q],
  );
  const load = useCallback(async () => {
    const request = ++latest.current;
    setError('');
    try {
      const next = await read();
      if (request === latest.current) setPage(next);
    } catch (e) {
      if (request === latest.current) setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [read]);
  useEffect(() => void load(), [load]);

  return (
    <>
      <LeadTabs current="companies" />
      <Field label="Search company names" type="search" value={q} onChange={(event) => setQ(event.target.value)} maxLength={100} required={false} />
      <InlineError message={page ? error : ''} />
      {!page ? (
        error ? <ErrorState message={`Could not load companies: ${error}`} onRetry={() => void load()} /> : <LoadingState label="Loading companies" />
      ) : page.items.length === 0 ? (
        <EmptyState title={q.trim() ? 'No company matches' : 'No companies yet'}>Companies come from converting signals or from a CSV import.</EmptyState>
      ) : (
        <Table caption="Companies" columns={['Company', 'Domain', 'Country', 'First recorded as']}>
          {page.items.map((company) => (
            <Row key={company.id}>
              <Cell label="Company">
                <Link href={`/leads/companies/${company.id}`} className="font-medium underline">
                  {company.name}
                </Link>
              </Cell>
              <Cell label="Domain">{company.domain ?? 'Unknown'}</Cell>
              <Cell label="Country">{company.country ?? 'Unknown'}</Cell>
              <Cell label="First recorded as">{words(company.firstOrigin)}</Cell>
            </Row>
          ))}
        </Table>
      )}
      {page?.nextCursor && (
        <Button
          variant="secondary"
          onClick={() =>
            void read(page.nextCursor!)
              .then((next) => setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor }))
              .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Request failed'))
          }
        >
          Load more
        </Button>
      )}
    </>
  );
}

export function CompanyScreen({ companyId }: { companyId: string }) {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/companies/${encodeURIComponent(companyId)}`;
  const [company, setCompany] = useState<CompanyDetail>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      setCompany(await api<CompanyDetail>('GET', url));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  if (error) return <ErrorState message={`Could not load the company: ${error}`} onRetry={() => void load()} />;
  if (!company) return <LoadingState label="Loading the company" />;
  const value = (held: string | null, source?: string | null) => (held ? `${held}${source ? ` (${source})` : ''}` : 'Unknown');

  return (
    <>
      <Link href="/leads/companies" className={link}>
        Back to companies
      </Link>
      <h2 className="text-xl font-semibold break-words">{company.name}</h2>
      <Card title="Company">
        <p className="text-sm break-words">
          Domain {value(company.domain)}. Country {value(company.country, company.countrySource)}. Language {value(company.language, company.languageSource)}.
        </p>
        <ul aria-label="Provenance" className="list-disc pl-5 text-sm">
          {company.sources.map((source, index) => (
            <li key={index}>
              {words(source.origin)}, {new Date(source.recordedAt).toLocaleString()}
            </li>
          ))}
        </ul>
      </Card>
      <CompanyFacts companyId={company.id} />
      <Card title="Evidence">
        <Signals signals={company.signals} />
      </Card>
    </>
  );
}
