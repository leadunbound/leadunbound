'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { LoadingState } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import type { Agent } from '@/lib/agents';
import { api } from '@/lib/api';
import { activationChecklist, fetchableSources, type CampaignFacts } from '@/lib/checklist';

/** The API returns at most this many conversations. */
const INBOX_PAGE = 200;

interface Row {
  key: string;
  label: string;
  done: boolean;
  unknown?: boolean;
  detail: string;
  resolve: { href: string; label: string } | null;
}

function Rows({ label, rows }: { label: string; rows: Row[] }) {
  return (
    <ul aria-label={label} className="divide-y divide-line text-sm">
      {rows.map((row) => (
        <li key={row.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
          <StatusPill tone={row.done ? 'success' : row.unknown ? 'neutral' : 'warning'} label={row.done ? 'Done' : row.unknown ? 'Not confirmed' : 'Missing'} />
          <span className="min-w-0 flex-1 basis-48 break-words">
            <span className="font-medium">{row.label}</span>
            <span className="block text-muted">{row.detail}</span>
          </span>
          {row.resolve && (
            <Link href={row.resolve.href} className="link-text">
              {row.resolve.label}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** One line per requirement, with the way to meet it. Activation is still decided by the server. */
export function ActivationStatus({ base, campaign, mailbox, agent, wizard }: { base: string; campaign: (CampaignFacts['campaign'] & { state: string }) | undefined; mailbox: CampaignFacts['mailbox']; agent?: Agent; wizard: (step: number) => string }) {
  const [read, setRead] = useState<Pick<CampaignFacts, 'windowSet' | 'replies'>>();
  useEffect(() => {
    void Promise.all([
      api<{ configured: boolean }>('GET', `${base}/sending-window`).then(
        (window) => window.configured,
        () => null,
      ),
      api<{ items: Array<{ address: string; held: boolean }> }>('GET', `${base}/inbox`).then(
        ({ items }) => ({ held: items.filter((conversation) => conversation.held).map((conversation) => conversation.address), complete: items.length < INBOX_PAGE }),
        () => null,
      ),
    ]).then(([windowSet, replies]) => setRead({ windowSet, replies }));
  }, [base, campaign, mailbox]);
  if (!read) return <LoadingState label="Checking the requirements" />;

  const items = activationChecklist({ campaign, mailbox, ...read });
  const missing = items.filter((item) => !item.done).length;
  const rows = items.map(({ resolve, ...item }) => ({ ...item, resolve: resolve && { label: resolve.label, href: resolve.to === 'sequence' ? wizard(4) : resolve.to } }));
  const state = campaign?.state;
  const summary =
    state === 'active'
      ? 'Active: the DEMO campaign is running.'
      : state === 'completed' || state === 'cancelled'
        ? `The campaign is ${state}.`
        : missing
          ? `Not ready: ${missing} of ${items.length} requirements missing or not confirmed.`
          : `Ready to ${state === 'paused' ? 'resume' : 'activate'}. Nothing is sent until you do.`;
  const draft = agent?.status === 'draft';
  const fetchable = fetchableSources(agent?.sources ?? []).length;

  return (
    <>
      <p role="status" className="text-sm font-semibold">
        {summary}
      </p>
      {draft && <p className="text-sm text-muted">The agent is a saved draft. A saved setup is not the same as being able to run or send.</p>}
      {state !== 'completed' && state !== 'cancelled' && <Rows label="Requirements to send" rows={rows} />}
      {agent && (
        <>
          <h3 className="text-sm font-semibold">Finding new leads (not needed to send)</h3>
          <Rows
            label="Requirements to find leads"
            rows={[
              { key: 'icp', label: 'Ideal customer profile', done: Boolean(agent.icp), detail: agent.icp?.name ?? 'None chosen.', resolve: agent.icp ? null : { href: wizard(2), label: 'Choose a profile' } },
              {
                key: 'source',
                label: 'A source that can be fetched',
                done: fetchable > 0,
                detail: agent.sources.length ? `${fetchable} of ${agent.sources.length} chosen sources can be fetched: ${agent.sources.map((source) => source.name).join(', ')}.${fetchable ? '' : ' Only TED and RSS sources are fetched.'}` : 'No source chosen.',
                resolve: fetchable > 0 ? null : { href: wizard(1), label: 'Review the sources' },
              },
            ]}
          />
        </>
      )}
    </>
  );
}
