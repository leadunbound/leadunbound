'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Choice } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';
import {
  FIELD_LABELS,
  ICP_FIELDS,
  additionKey,
  chosenChanges,
  fieldsFor,
  isPending,
  problemText,
  type Icp,
  type IcpField,
  type IcpProposal,
} from '@/lib/knowledge';

/** A suggestion is a diff: what is ticked or given a field is added, and nothing else. */
export function Proposal({ base, icp, proposal, onDone }: { base: string; icp: Icp; proposal: IcpProposal; onDone: (notice: string) => Promise<void> }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [placed, setPlaced] = useState<Record<string, IcpField | ''>>({});
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { changes, notAdded, any } = chosenChanges(proposal, ticked, placed);
  const additions = ICP_FIELDS.flatMap((field) => (proposal.add?.[field] ?? []).map((value) => ({ field, value })));
  const readable = proposal.add !== null;
  const left = notAdded.length ? ` Not added, because no field was chosen: ${notAdded.join(', ')}.` : '';

  async function send(body: unknown, notice: string) {
    setError('');
    setBusy(true);
    try {
      await api('POST', `${base}/icps/${icp.id}/proposals/${proposal.id}/accept`, body);
      setConfirming(false);
      await onDone(notice);
    } catch (e) {
      setConfirming(false);
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  const accept = () => send({ baseVersion: icp.version, changes }, `Saved as a new version.${left}`);
  const discard = () => send({ baseVersion: icp.version, changes: {} }, 'Suggestion discarded. The ICP did not change.');

  function submit(event: FormEvent) {
    event.preventDefault();
    // Accepting closes the suggestion, so what stays out is said first.
    if (notAdded.length) setConfirming(true);
    else void accept();
  }

  async function cancel() {
    try {
      await api('POST', `${base}/ai/tasks/${proposal.id}/cancel`);
      await onDone('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  if (isPending(proposal.status)) {
    return (
      <div className="space-y-2 text-sm">
        <p role="status">Preparing suggestions. You can leave this page.</p>
        <Button variant="secondary" aria-label={`Cancel suggestion for ${icp.name}`} onClick={() => void cancel()}>
          Cancel suggestion
        </Button>
        <InlineError message={error} />
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-control border border-info p-3 text-sm" aria-label={`Suggested changes to ${icp.name}`}>
      <p className="font-medium">Suggested changes (not part of this ICP)</p>
      {proposal.status !== 'succeeded' && (
        <p className="break-words">
          {proposal.status === 'failed' ? `The suggestion failed: ${problemText(proposal.error ?? 'unknown')}` : 'The suggestion was cancelled.'}{' '}
          <span className="text-muted">{`Task ${proposal.id}`}</span>
        </p>
      )}
      {proposal.status === 'succeeded' && !readable && <p>This suggestion can no longer be used.</p>}
      {readable && !additions.length && !proposal.exclusions.length && <p>Nothing new is suggested.</p>}

      {additions.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="font-medium">Additions</legend>
          {additions.map(({ field, value }) => {
            const key = additionKey(field, value);
            return (
              <label key={key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-6 shrink-0"
                  checked={ticked.has(key)}
                  onChange={(event) => {
                    const next = new Set(ticked);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    setTicked(next);
                  }}
                />
                <span className="min-w-0 break-words">{`${FIELD_LABELS[field]}: ${value}`}</span>
              </label>
            );
          })}
        </fieldset>
      )}

      {proposal.exclusions.length > 0 && (
        <fieldset className="space-y-2 rounded-control border border-warning p-3">
          <legend className="px-1 font-medium text-warning">Suggested exclusions: not added</legend>
          <p>The suggestion does not say what these exclude. Each one stays out unless you choose a field for it.</p>
          {proposal.exclusions.map((value) => (
            <Choice key={value} label={`Exclude "${value}" as`} value={placed[value] ?? ''} onChange={(event) => setPlaced({ ...placed, [value]: event.target.value as IcpField | '' })}>
              <option value="">Do not add</option>
              {fieldsFor(value).map((field) => (
                <option key={field} value={field}>
                  {FIELD_LABELS[field]}
                </option>
              ))}
            </Choice>
          ))}
        </fieldset>
      )}

      {proposal.unusable.length > 0 && (
        <p className="break-words text-muted">Could not be used (not a two-letter country code, or too long): {proposal.unusable.join(', ')}</p>
      )}
      <InlineError message={error} />
      <div className="flex flex-wrap gap-2">
        {readable && (additions.length > 0 || proposal.exclusions.length > 0) && (
          <Button type="submit" disabled={busy || !any}>
            Accept selected
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => void discard()}>
          Discard suggestion
        </Button>
      </div>

      <Dialog open={confirming} title="Some exclusions will not be added" onClose={() => setConfirming(false)}>
        <p className="break-words">No field is chosen for: {notAdded.join(', ')}. The ICP will not exclude them.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" autoFocus onClick={() => setConfirming(false)}>
            Go back
          </Button>
          <Button disabled={busy} onClick={() => void accept()}>
            Accept without them
          </Button>
        </div>
      </Dialog>
    </form>
  );
}
