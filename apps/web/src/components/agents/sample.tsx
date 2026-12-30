'use client';

import { useCallback, useEffect, useState } from 'react';
import { ScoreExplanation } from '@/components/leads/score';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Choice, Form } from '@/components/ui/form';
import { EmptyState, InlineError, LoadingState } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import { REASONS, chosenExclusions, reasonText, type Agent, type Lead, type Preview, type Proposed } from '@/lib/agents';
import { ApiError, api } from '@/lib/api';
import { FIELD_LABELS } from '@/lib/knowledge';
import { scoreText } from '@/lib/leads';
import { OUTCOME_LABELS, OUTCOME_TONES } from '@/lib/signals';

/** Which sample this browser last saw for an agent: an identifier only, never lead data. */
const key = (agentId: string) => `preview:${agentId}`;
const remembered = (agentId: string) => {
  try {
    return window.localStorage.getItem(key(agentId));
  } catch {
    return null;
  }
};
const remember = (agentId: string, previewId: string) => {
  try {
    window.localStorage.setItem(key(agentId), previewId);
  } catch {
    // The sample is then shown until the page is left.
  }
};

const name = (lead: Lead) => [lead.contact.firstName, lead.contact.lastName].filter(Boolean).join(' ') || 'Name unknown';

/** Up to five leads with their evidence. Nothing here sends anything. */
export function Sample({ agent }: { agent: Agent }) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const previews = `${base}/agents/${agent.id}/previews`;
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(
    async (id: string) => {
      try {
        setPreview(await api<Preview>('GET', `${previews}/${id}`));
      } catch (e) {
        setPreview(undefined);
        // A sample that no longer exists is not an error: a new one can be made.
        if (!(e instanceof ApiError && e.status === 404)) setError(e instanceof Error ? e.message : 'Request failed');
      }
    },
    [previews],
  );
  useEffect(() => {
    const id = remembered(agent.id);
    void (id ? load(id) : Promise.resolve()).finally(() => setLoading(false));
  }, [agent.id, load]);

  async function run(action: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  const create = () =>
    run(async () => {
      const made = await api<Preview>('POST', previews);
      remember(agent.id, made.id);
      setPreview(made);
    });

  if (loading) return <LoadingState label="Loading the sample" />;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">A sample shows at most five stored contacts that fit this agent, with the evidence for each. It contacts nobody.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || !agent.icp} onClick={() => void create()}>
          {preview ? 'Run sample again' : 'Show sample'}
        </Button>
        {!agent.icp && <span className="text-sm text-muted">Choose an ICP first: the sample is matched against it.</span>}
      </div>
      <InlineError message={error} />
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {preview && preview.results.length === 0 && (
        <EmptyState title="No leads to show">
          A lead is a stored contact tied to one of the agent&apos;s sources that the ICP does not rule out and the blocklist does not name. Signals alone make no leads; owners and admins can import contacts under Leads.
        </EmptyState>
      )}
      {preview && preview.results.length > 0 && (
        <>
          <p className="text-sm">
            Matched against {preview.icp.name}, version {preview.icp.version}.
          </p>
          <ul aria-label="Sample leads" className="space-y-3">
            {preview.results.map((lead) => (
              <li key={lead.leadId}>
                <LeadCard base={base} previewId={preview.id} lead={lead} onSaved={() => load(preview.id)} />
              </li>
            ))}
          </ul>
        </>
      )}
      {preview?.proposal && (
        <Proposal
          key={`${preview.id}:${preview.proposal.baseVersion}:${JSON.stringify(preview.proposal.exclusions)}`}
          proposal={preview.proposal}
          busy={busy}
          onAccept={(exclusions) =>
            run(async () => {
              await api('POST', `${previews}/${preview.id}/accept`, { baseVersion: preview.proposal!.baseVersion, exclusions });
              await load(preview.id);
              setNotice('Saved as a new ICP version. Run the sample again to see its effect.');
            })
          }
        />
      )}
    </div>
  );
}

function LeadCard({ base, previewId, lead, onSaved }: { base: string; previewId: string; lead: Lead; onSaved: () => Promise<void> }) {
  const [verdict, setVerdict] = useState<string>(lead.feedback?.verdict ?? '');
  const person = name(lead);
  const failing = lead.icp.reasons as Array<{ explanation: string; outcome: string }>;
  return (
    <article aria-label={person} className="space-y-3 rounded-card border border-line bg-surface p-4 text-sm">
      <div>
        <h3 className="text-base font-semibold break-words">{person}</h3>
        <p className="break-words">
          {lead.contact.jobTitle ?? 'Job title unknown'} · {lead.company ? `${lead.company.name} (${lead.company.country ?? 'country unknown'})` : 'Company unknown'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <StatusPill tone={OUTCOME_TONES[lead.icp.outcome]} label={OUTCOME_LABELS[lead.icp.outcome]} />
        <StatusPill tone="neutral" label={`Verification: ${lead.contact.verification.replaceAll('_', ' ')}`} />
        <StatusPill tone="neutral" label={`Contact eligibility: ${lead.eligibility}`} />
        <StatusPill tone="neutral" label={`Score: ${scoreText(lead.score)}`} />
      </div>
      <details>
        <summary className="min-h-6 cursor-pointer font-medium">Evidence for {person}</summary>
        <div className="mt-2 space-y-2">
          <ScoreExplanation score={lead.score} />
          <ul aria-label="ICP reasons" className="list-disc pl-5">
            {failing.map((reason) => (
              <li key={reason.explanation} className="break-words">
                {reason.explanation}
              </li>
            ))}
            {failing.length === 0 && <li>The ICP states no criteria.</li>}
          </ul>
          <ul aria-label="Where the contact came from" className="list-disc pl-5">
            {lead.evidence.processing.map((record, index) => (
              <li key={index} className="break-words">
                Origin: {record.origin}, collected {new Date(record.collectedAt).toLocaleDateString()}, legal basis: {record.basis.replaceAll('_', ' ')}
              </li>
            ))}
            {lead.evidence.processing.length === 0 && <li>No processing record.</li>}
          </ul>
          <ul aria-label="Signals of the company" className="list-disc pl-5">
            {lead.evidence.signals.map((signal) => (
              <li key={signal.id} className="break-words">
                <a href={signal.url} target="_blank" rel="noopener noreferrer" className="underline">
                  {signal.title}
                </a>
                , {new Date(signal.datedAt).toLocaleDateString()}, company identity {signal.identity}
              </li>
            ))}
            {lead.evidence.signals.length === 0 && <li>No signals recorded for this company.</li>}
          </ul>
        </div>
      </details>
      <div role="group" aria-label={`Feedback on ${person}`}>
        <Form
          submit="Save feedback"
          onSubmit={async (data) => {
            if (!data.verdict) throw new Error('Choose accept or reject');
            await api('POST', `${base}/leads/${lead.leadId}/feedback`, {
              previewId,
              verdict: data.verdict,
              ...(data.verdict === 'reject' ? { reason: data.reason } : {}),
              ...(data.identity ? { identity: data.identity } : {}),
            });
            await onSaved();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <Choice label="Verdict" name="verdict" value={verdict} onChange={(event) => setVerdict(event.target.value)}>
              <option value="">Choose</option>
              <option value="accept">Accept</option>
              <option value="reject">Reject</option>
            </Choice>
            {verdict === 'reject' && (
              <Choice label="Reason" name="reason" defaultValue={lead.feedback?.reason ?? REASONS[0]}>
                {REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {reasonText(reason)}
                  </option>
                ))}
              </Choice>
            )}
            <Choice label="Identity" hint="Right person and company? Changes neither verification nor eligibility." name="identity" defaultValue={lead.feedback?.identity ?? ''}>
              <option value="">Not judged</option>
              <option value="confirmed">Confirmed</option>
              <option value="unconfirmed">Unconfirmed</option>
            </Choice>
          </div>
        </Form>
        {lead.feedback && (
          <p className="mt-2 text-muted">
            Saved: {lead.feedback.verdict === 'accept' ? 'accepted' : `rejected for ${reasonText(lead.feedback.reason!)}`}
            {lead.feedback.identity ? `, identity ${lead.feedback.identity}` : ''}.
          </p>
        )}
      </div>
    </article>
  );
}

function Proposal({ proposal, busy, onAccept }: { proposal: Proposed; busy: boolean; onAccept: (exclusions: Proposed['exclusions']) => Promise<void> }) {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const chosen = chosenExclusions(proposal, unticked);
  const values = (['titles', 'countries'] as const).flatMap((field) => proposal.exclusions[field].map((value) => ({ field, value })));
  return (
    <section aria-label="Proposed ICP change" className="space-y-2 rounded-control border border-info p-3 text-sm">
      <h3 className="font-medium">Proposed ICP change (not applied)</h3>
      {values.map(({ field, value }) => {
        const id = `${field}\n${value}`;
        return (
          <label key={id} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-6 shrink-0"
              checked={!unticked.has(id)}
              onChange={(event) => {
                const next = new Set(unticked);
                if (event.target.checked) next.delete(id);
                else next.add(id);
                setUnticked(next);
              }}
            />
            <span className="min-w-0 break-words">{`Add to excluded ${FIELD_LABELS[field].toLowerCase()}: ${value}`}</span>
          </label>
        );
      })}
      {proposal.nothingRecorded.length > 0 && <p>Nothing to propose for {proposal.nothingRecorded.map(reasonText).join(', ')}: it is not recorded for these leads. Edit the ICP by hand if you need to.</p>}
      {values.length > 0 && (
        <Button disabled={busy || !chosen} onClick={() => chosen && void onAccept(chosen)}>
          Accept change
        </Button>
      )}
    </section>
  );
}
