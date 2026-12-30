'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FIELD_LABELS, exclusionFor, withExclusion, type DismissReason, type IcpChoice } from '@/lib/knowledge';
import { DISMISS_REASONS, triage, words, type Signal } from '@/lib/signals';

/**
 * Dismisses with a reason, then offers the ICP change the reason suggests. The change is shown as a
 * difference and saved only when the person accepts it.
 */
export function Dismiss({
  base,
  signal,
  onClose,
  onDismissed,
  onIcpChanged,
}: {
  base: string;
  signal: Signal;
  onClose: () => void;
  onDismissed: (changed: Partial<Signal>) => void;
  onIcpChanged: () => Promise<void>;
}) {
  const [offer, setOffer] = useState<{ icps: IcpChoice[]; reason: DismissReason }>();
  const [icpId, setIcpId] = useState('');
  const [value, setValue] = useState('');
  // An ICP describes companies, so the country offered is a linked company's, never the event's.
  const company = { country: signal.companies.find((item) => item.country)?.country ?? null };
  const suggestion = offer && exclusionFor(offer.reason, company);
  const icp = offer?.icps.find((item) => item.id === icpId);
  const change = icp && suggestion ? withExclusion(icp.criteria, suggestion.field, value) : null;

  async function dismiss({ reason }: Record<string, string>) {
    onDismissed(triage(await api<Signal>('PUT', `${base}/signals/${signal.id}/state`, { state: 'dismissed', reason })));
    const suggested = exclusionFor(reason as DismissReason, company);
    // The current versions, so the difference shown is against what is there now.
    const { items } = suggested ? await api<{ items: IcpChoice[] }>('GET', `${base}/icps`) : { items: [] };
    if (!suggested || !items.length) return onClose();
    setIcpId(items.find((item) => item.id === signal.icp.results.find((result) => result.outcome === 'match')?.id)?.id ?? items[0]!.id);
    setValue(suggested.value);
    setOffer({ icps: items, reason: reason as DismissReason });
  }

  if (!offer || !suggestion || !icp) {
    return (
      <Dialog open title="Dismiss signal?" onClose={onClose}>
        <p className="text-sm break-words">{signal.title}</p>
        <Form
          submit="Dismiss"
          onSubmit={dismiss}
          secondary={
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          }
        >
          <Choice label="Reason" name="reason">
            {DISMISS_REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {words(reason)}
              </option>
            ))}
          </Choice>
        </Form>
      </Dialog>
    );
  }

  return (
    <Dialog open title="Change an ICP too?" onClose={onClose}>
      <p className="text-sm">The signal is dismissed. You can also exclude this kind of event, or leave your ICPs as they are.</p>
      <Form
        submit="Accept change"
        onSubmit={async () => {
          if (!change) throw new Error('Enter a value this ICP does not already exclude');
          await api('POST', `${base}/icps/${icp.id}/versions`, { baseVersion: icp.version, criteria: change.criteria });
          await onIcpChanged();
          onClose();
        }}
        secondary={
          <Button variant="secondary" onClick={onClose}>
            Leave ICPs unchanged
          </Button>
        }
      >
        <Choice label="ICP" value={icpId} onChange={(event) => setIcpId(event.target.value)}>
          {offer.icps.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Choice>
        <Field label={`Exclude from ${FIELD_LABELS[suggestion.field].toLowerCase()}`} value={value} maxLength={100} onChange={(event) => setValue(event.target.value)} />
        <p className="text-sm break-words" role="status">
          {change ? `Proposed: ${change.diff}` : 'No change proposed yet.'}
        </p>
      </Form>
    </Dialog>
  );
}
