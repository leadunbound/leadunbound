import { StatusPill } from '@/components/ui/status';
import { attention, statusPill, type Agent } from '@/lib/agents';

/** A campaign that was never activated sends nothing. */
const SEND_STATUS = { draft: 'sourcing only', active: 'DEMO campaign active', paused: 'DEMO campaign paused', completed: 'DEMO campaign completed', cancelled: 'DEMO campaign cancelled' };

/** Run status and send status are separate, and always shown (DESIGN-SYSTEM). */
export function AgentPills({ agent }: { agent: Agent }) {
  const run = statusPill(agent);
  return (
    <span className="flex flex-wrap gap-2">
      <StatusPill tone={run.tone} label={run.label} />
      <StatusPill tone="neutral" label={`Send status: ${agent.campaignState ? SEND_STATUS[agent.campaignState] : 'sourcing only'}`} />
    </span>
  );
}

export function Attention({ agent }: { agent: Agent }) {
  const reasons = attention(agent);
  return reasons.length ? (
    <div className="text-sm">
      <p className="font-medium text-warning">Needs attention</p>
      <ul aria-label={`Attention for ${agent.name}`} className="list-disc pl-5">
        {reasons.map((reason) => (
          <li key={reason} className="break-words">
            {reason}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

export const when = (at: string | null): string => (at ? new Date(at).toLocaleString() : 'never');

export const nextRunText = (nextRun: string | null): string => (nextRun === null ? 'none while stopped' : nextRun === 'manual only' ? nextRun : when(nextRun));
