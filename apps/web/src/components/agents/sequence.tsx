'use client';

import { Button } from '@/components/ui/button';
import { MAX_STEPS, MAX_WAIT, MIN_WAIT, waitHint } from '@/lib/sequence';

const step = 'space-y-2 rounded-control border border-line bg-surface p-3';
const number = 'mr-2 inline-flex size-6 items-center justify-center rounded-full border border-accent text-xs font-semibold text-accent';

/** A saved sequence, in order. */
export function SequenceView({ delays }: { delays: number[] }) {
  return (
    <ol aria-label="Sequence" className="space-y-2 text-sm">
      {delays.map((hours, index) => (
        <li key={index} className={step}>
          <span className={number}>{index + 1}</span>
          <span className="font-medium">{index ? `Follow-up ${index}` : 'First message'}</span>
          <span className="text-muted">{index ? ` · waits ${hours} hours (${waitHint(String(hours))})` : ' · on activation'}</span>
        </li>
      ))}
    </ol>
  );
}

/** The same values as before: the hours to wait before each follow-up. */
export function SequenceSteps({ waits, onChange }: { waits: string[]; onChange: (waits: string[]) => void }) {
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="font-medium">Messages</legend>
      <ol className="space-y-2">
        <li className={step}>
          <span className={number}>1</span>
          <span className="font-medium">First message</span>
          <span className="text-muted"> · on activation, once approved</span>
        </li>
        {waits.map((wait, index) => (
          <li key={index} className={step}>
            <p>
              <span className={number}>{index + 2}</span>
              <span className="font-medium">Follow-up {index + 1}</span>
            </p>
            <label htmlFor={`wait-${index}`} className="block font-medium">
              Hours to wait before follow-up {index + 1}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={`wait-${index}`}
                type="number"
                required
                min={MIN_WAIT}
                max={MAX_WAIT}
                step={1}
                value={wait}
                aria-describedby={`wait-hint-${index}`}
                onChange={(event) => onChange(waits.map((held, at) => (at === index ? event.target.value : held)))}
                className="min-h-10 w-32 rounded-control border border-control bg-surface px-3 py-1.5 text-base"
              />
              <span id={`wait-hint-${index}`} className="text-muted">
                {waitHint(wait)}
              </span>
              <Button variant="ghost" aria-label={`Remove follow-up ${index + 1}`} onClick={() => onChange(waits.filter((_, at) => at !== index))}>
                Remove
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <Button variant="secondary" disabled={waits.length >= MAX_STEPS - 1} onClick={() => onChange([...waits, '72'])}>
        Add follow-up
      </Button>
      <p className="text-muted">
        {waits.length >= MAX_STEPS - 1 ? `The limit is ${MAX_STEPS} messages.` : `Each follow-up waits at least ${MIN_WAIT} hours after the message before it. Every message needs approval.`}
      </p>
    </fieldset>
  );
}
