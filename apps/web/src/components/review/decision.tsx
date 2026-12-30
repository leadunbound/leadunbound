'use client';

import { useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';
import { LEAD_REASONS, words, type LeadReview } from '@/lib/leads';

/** Approve or reject one lead. Rejecting needs a reason. */
export function Decision({ leadId, review, onDecided }: { leadId: string; review: LeadReview | null; onDecided: () => void | Promise<void> }) {
  const { workspace } = useSession();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function decide(body: { decision: 'approve' | 'reject'; reason?: string }) {
    setBusy(true);
    setError('');
    try {
      await api('POST', `/api/v1/workspaces/${workspace.id}/leads/${leadId}/review`, body);
      await onDecided();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 text-sm">
      <p>
        {review
          ? `${review.state === 'approved' ? 'Approved' : `Rejected: ${words(review.reason!)}`} on ${new Date(review.decidedAt).toLocaleString()}`
          : 'Not reviewed yet.'}
      </p>
      <InlineError message={error} />
      <div className="flex flex-wrap items-end gap-2">
        <Button disabled={busy || review?.state === 'approved'} onClick={() => void decide({ decision: 'approve' })}>
          Approve
        </Button>
        <Choice label="Reason to reject" value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)}>
          <option value="">Choose a reason</option>
          {LEAD_REASONS.map((value) => (
            <option key={value} value={value}>
              {words(value)}
            </option>
          ))}
        </Choice>
        <Button variant="secondary" disabled={busy || !reason} onClick={() => void decide({ decision: 'reject', reason })}>
          Reject
        </Button>
      </div>
    </div>
  );
}
