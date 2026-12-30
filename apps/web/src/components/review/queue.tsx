'use client';

import { Outreach } from '@/components/agents/campaign';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Decision } from '@/components/review/decision';
import { ScoreExplanation } from '@/components/leads/score';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { personName, words, type IcpOutcome, type Score } from '@/lib/leads';

interface Lead {
  leadId: string;
  contact: { email: string | null; firstName: string | null; lastName: string | null; jobTitle: string | null; verification: string };
  company: { id: string; name: string; country: string | null } | null;
  icp: IcpOutcome;
  score: Score;
  evidence: { processing: Array<{ basis: string; origin: string }>; signals: Array<{ id: string; title: string; url: string }> };
}
interface Page {
  items: Lead[];
  nextCursor: string | null;
}

export function ReviewQueue() {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/review`;
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');

  const load = useCallback(
    async (cursor?: string) => {
      setError('');
      try {
        const next = await api<Page>('GET', `${url}${cursor ? `?cursor=${cursor}` : ''}`);
        setPage((held) => (cursor && held ? { items: [...held.items, ...next.items], nextCursor: next.nextCursor } : next));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Request failed');
      }
    },
    [url],
  );
  useEffect(() => void load(), [load]);

  if (error && !page) return <ErrorState message={`Could not load the review queue: ${error}`} onRetry={() => void load()} />;
  if (!page) return <LoadingState label="Loading the review queue" />;
  // A decided lead leaves the list; the next page is read from where this one ended.
  const decided = (id: string) => setPage((held) => held && { ...held, items: held.items.filter((lead) => lead.leadId !== id) });

  return (
    <>
      <Outreach review />
      <InlineError message={error} />
      {page.items.length === 0 && !page.nextCursor && <EmptyState title="Nothing to review">New contacts appear here.</EmptyState>}
      {page.items.map((lead) => (
        <Card key={lead.leadId} title={personName(lead.contact)}>
          <p className="text-sm break-words">
            {lead.contact.jobTitle ?? 'Job title unknown'}
            {lead.company ? ` at ${lead.company.name}, country ${lead.company.country ?? 'unknown'}` : ', company unknown'}. Verification: {words(lead.contact.verification)}.
          </p>
          <ScoreExplanation score={lead.score} icp={lead.icp} />
          <ul aria-label="Evidence" className="list-disc space-y-1 pl-5 text-sm">
            {lead.evidence.signals.map((signal) => (
              <li key={signal.id} className="break-words">
                <a href={signal.url} target="_blank" rel="noopener noreferrer" className="underline">
                  {signal.title}
                </a>
              </li>
            ))}
            {lead.evidence.processing.map((record, index) => (
              <li key={index}>
                Recorded as {words(record.origin)}, legal basis {words(record.basis)}
              </li>
            ))}
          </ul>
          <Link href={`/leads/${lead.leadId}`} className="inline-flex min-h-9 items-center text-sm font-medium text-accent underline">
            Open the contact
          </Link>
          <Decision leadId={lead.leadId} review={null} onDecided={() => decided(lead.leadId)} />
        </Card>
      ))}
      {page.nextCursor && (
        <Button variant="secondary" onClick={() => void load(page.nextCursor!)}>
          Load more
        </Button>
      )}
    </>
  );
}
