import { words, type CompanyDetail } from '@/lib/leads';

/** The evidence about a company, with how sure its link to the company is. Text only. */
export function Signals({ signals }: { signals: CompanyDetail['signals'] }) {
  return signals.length ? (
    <ul aria-label="Signals" className="list-disc space-y-1 pl-5 text-sm">
      {signals.map((signal) => (
        <li key={signal.id} className="break-words">
          <a href={signal.url} target="_blank" rel="noopener noreferrer" className="underline">
            {signal.title}
          </a>
          : company identity {signal.identity}, matched by {words(signal.matchMethod)}
        </li>
      ))}
    </ul>
  ) : (
    <p className="text-sm">No signals recorded for this company.</p>
  );
}
