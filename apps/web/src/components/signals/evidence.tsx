'use client';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { originalValues, words, type Signal } from '@/lib/signals';
import { CorrectCompany, CorrectSignal } from './correct';

/** What is stored about the event and its companies. Owners and Admins can correct it here. */
export function Evidence({
  base,
  signal,
  manage,
  onClose,
  onCorrected,
}: {
  base: string;
  signal: Signal;
  manage: boolean;
  onClose: () => void;
  onCorrected: () => Promise<void>;
}) {
  const original = originalValues(signal);
  return (
    <Dialog open placement="right" title="Evidence" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="font-medium break-words">{signal.title}</p>
        <p className="break-words">{signal.excerpt ?? 'No excerpt is stored.'}</p>
        <p className="text-muted">Source facts only. No model inference is stored for this item.</p>
        <ul className="space-y-2">
          {signal.sources.map((source) => (
            <li key={`${source.sourceId}.${source.url}.${source.retrievedAt}`} className="rounded-control border border-line p-2">
              <p className="font-medium break-words">{source.sourceName}</p>
              <p>
                {words(source.origin)}, retrieved {new Date(source.retrievedAt).toLocaleString()}
              </p>
              <a href={source.url} target="_blank" rel="noopener noreferrer" className="break-all text-accent underline">
                {source.url}
              </a>
            </li>
          ))}
        </ul>
        <p className="text-muted">
          First recorded as {signal.firstOrigin}. Event country {signal.country ? `${signal.country} (${signal.countrySource})` : 'unknown'}, language{' '}
          {signal.language ? `${signal.language} (${signal.languageSource})` : 'unknown'}. Kept until {new Date(signal.expiresAt).toLocaleDateString()}.
        </p>
        {original.length > 0 && <p className="break-words text-muted">Corrected. Originally recorded: {original.join(', ')}.</p>}
        {signal.companies.map((company) => (
          <p key={company.id} className="break-words text-muted">
            Company {company.name}: domain {company.domain ?? 'unknown'}, country {company.country ? `${company.country} (${company.countrySource})` : 'unknown'}, language{' '}
            {company.language ? `${company.language} (${company.languageSource})` : 'unknown'}.
          </p>
        ))}
        {manage && (
          <>
            <CorrectSignal base={base} signal={signal} onCorrected={onCorrected} />
            {signal.companies.map((company) => (
              <CorrectCompany key={company.id} base={base} company={company} onCorrected={onCorrected} />
            ))}
          </>
        )}
      </div>
      <Button variant="secondary" autoFocus onClick={onClose}>
        Close
      </Button>
    </Dialog>
  );
}
