import { Icon, type IconName } from './icons';

const tones = {
  neutral: ['text-muted', 'clock'],
  info: ['text-info', 'clock'],
  success: ['text-success', 'check'],
  warning: ['text-warning', 'alert'],
  danger: ['text-danger', 'alert'],
} as const satisfies Record<string, readonly [string, IconName]>;

/** Always icon and word, never colour alone. */
export function StatusPill({ tone, label }: { tone: keyof typeof tones; label: string }) {
  const [colour, icon] = tones[tone];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-xs font-medium ${colour}`}>
      <Icon name={icon} width={14} height={14} />
      {label}
    </span>
  );
}

export function DemoBadge() {
  return <span className="rounded border border-warning px-1.5 py-0.5 text-xs font-semibold text-warning">DEMO</span>;
}
