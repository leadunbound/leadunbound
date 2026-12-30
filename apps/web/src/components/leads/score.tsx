import { words, type IcpOutcome, type Score } from '@/lib/leads';

/** The score of ADR-007 with each component and why, and the ICP outcome behind the fit. It grants nothing. */
export function ScoreExplanation({ score, icp }: { score: Score | null; icp?: IcpOutcome | null }) {
  if (!score) return <p className="text-sm">Not scored.</p>;
  const reasons = [...new Set(icp?.results.flatMap((result) => result.reasons.map((reason) => reason.explanation)))];
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">
        Score {score.total} of 100, {score.band}
        {score.unknown.length > 0 && `. Unknown: ${score.unknown.map(words).join(', ')}`}
      </p>
      <progress value={score.total} max={100} aria-hidden="true" className="block h-1.5 w-full max-w-60 appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent" />
      <ul aria-label="Score components" className="list-disc space-y-1 pl-5">
        {score.components.map((part) => (
          <li key={part.name} className="break-words">
            {words(part.name)}: {part.value ?? 'unknown'}, weight {part.weight}%. {part.reason}
          </li>
        ))}
      </ul>
      {reasons.length > 0 && (
        <ul aria-label="ICP reasons" className="list-disc space-y-1 pl-5">
          {reasons.map((reason) => (
            <li key={reason} className="break-words">
              {reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
