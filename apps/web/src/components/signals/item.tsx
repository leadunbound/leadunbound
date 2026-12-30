'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/status';
import { OUTCOME_LABELS, OUTCOME_TONES, typeText, words, type Signal } from '@/lib/signals';

const day = (value: string) => new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' });

export function SignalItem({
  signal,
  onSave,
  onRestore,
  onDismiss,
  onConvert,
  onEvidence,
}: {
  signal: Signal;
  onSave: () => void;
  onRestore: () => void;
  onDismiss: () => void;
  onConvert: () => void;
  onEvidence: () => void;
}) {
  const id = useId();
  const source = signal.sources[0];
  const dismissed = signal.state === 'dismissed';
  return (
    <li>
      <article aria-labelledby={id} className="space-y-2 rounded-card border border-line bg-surface p-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <StatusPill tone={OUTCOME_TONES[signal.icp.outcome]} label={OUTCOME_LABELS[signal.icp.outcome]} />
          {signal.state === 'saved' && <StatusPill tone="info" label="Saved" />}
          {dismissed && <StatusPill tone="neutral" label={`Dismissed: ${words(signal.dismissReason ?? 'other').toLowerCase()}`} />}
        </div>
        <h2 id={id} className="text-base font-semibold break-words">
          {signal.title}
        </h2>
        {signal.excerpt && <p className="break-words">{signal.excerpt}</p>}
        <p className="break-words text-muted">
          {typeText(signal)} · Event country {signal.country ?? 'unknown'} · Event {signal.eventDate ? day(signal.eventDate) : 'date unknown'} ·
          Retrieved {day(signal.retrievedAt)}
        </p>
        <p className="break-words">
          <a href={signal.url} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline">
            Open original source
          </a>{' '}
          <span className="text-muted">{source ? `${source.sourceName}${signal.sources.length > 1 ? ' and others' : ''}` : 'Source deleted'}</span>
        </p>
        {signal.companies.length > 0 && (
          <p className="break-words">
            {signal.companies.map((company) => `Company: ${company.name} (country ${company.country ?? 'unknown'}, identity ${company.identity})`).join(' · ')}
          </p>
        )}
        {signal.icp.results.length > 0 && (
          <details>
            <summary className="min-h-6 cursor-pointer font-medium">Matched ICP criteria</summary>
            {signal.icp.results.map((result) => (
              <div key={result.id} className="mt-2">
                <p className="font-medium break-words">
                  {result.name}: {OUTCOME_LABELS[result.outcome]}
                </p>
                <ul>
                  {result.reasons.map((reason) => (
                    <li key={`${reason.rule}.${reason.field}`} className="break-words">
                      {reason.rule === 'exclusion' ? 'Exclusion' : 'Criterion'}, {reason.outcome === 'no_match' ? 'fails' : reason.outcome === 'match' ? 'passes' : 'unknown'}: {reason.explanation}
                    </li>
                  ))}
                  {result.reasons.length === 0 && <li>No criteria stated.</li>}
                </ul>
              </div>
            ))}
          </details>
        )}
        {signal.priority && <p className="break-words text-muted">Priority: {signal.priority.reasons.join(' · ')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" aria-label={`Evidence for ${signal.title}`} onClick={onEvidence}>
            Evidence
          </Button>
          {dismissed ? (
            <Button variant="secondary" aria-label={`Restore ${signal.title}`} onClick={onRestore}>
              Restore
            </Button>
          ) : (
            <>
              <Button variant="secondary" aria-label={`${signal.state === 'saved' ? 'Remove save from' : 'Save'} ${signal.title}`} onClick={onSave}>
                {signal.state === 'saved' ? 'Remove save' : 'Save'}
              </Button>
              <Button variant="secondary" aria-label={`Convert ${signal.title} to a company`} onClick={onConvert}>
                Convert
              </Button>
              <Button variant="secondary" aria-label={`Dismiss ${signal.title}`} onClick={onDismiss}>
                Dismiss
              </Button>
            </>
          )}
        </div>
      </article>
    </li>
  );
}
