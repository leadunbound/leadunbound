import { STAGES, STAGE_LABELS, type Counts as Values } from '@/lib/agents';

/** The stages of the last counted run, each on its own. No run, no numbers. */
export function Counts({ counts }: { counts: Values | null }) {
  if (!counts) return <p className="text-sm text-muted">No counts: no run has read from a source yet.</p>;
  return (
    <dl aria-label="Counts from the last run" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {STAGES.map((stage) => (
        <div key={stage} className="flex gap-1">
          <dt className="text-muted">{STAGE_LABELS[stage]}:</dt>
          <dd className="font-medium">{counts[stage]}</dd>
        </div>
      ))}
    </dl>
  );
}
