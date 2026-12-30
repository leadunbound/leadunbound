import Link from 'next/link';
import { Icon } from './icons';

export interface StepItem {
  key: string;
  label: string;
  /** Absent when the step cannot be opened yet. */
  href?: string;
  current?: boolean;
  done?: boolean;
  /** A word under the label: the state is never colour alone. */
  note?: string;
}

/** Progress through an ordered set-up. Side by side on wide screens, stacked on a phone. */
export function Stepper({ label, steps, numbered = true }: { label: string; steps: StepItem[]; /** False when the labels carry their own numbers. */ numbered?: boolean }) {
  return (
    <ol aria-label={label} className="grid grid-cols-5 gap-1.5 sm:gap-2">
      {steps.map((step, index) => {
        const box = `flex h-full min-h-11 items-center justify-center gap-2 rounded-control border p-2 text-sm sm:flex-col sm:items-start sm:justify-start ${
          step.current ? 'border-accent bg-accent-soft' : step.href ? 'border-line bg-surface hover:border-control' : 'border-dashed border-control'
        }`;
        const content = (
          <>
            {/* On a phone only the markers show; the current step's name heads the page below. */}
            <span
              aria-hidden="true"
              className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${numbered || step.done ? '' : 'sm:hidden'} ${
                step.done ? 'border-accent bg-accent text-on-accent' : step.current ? 'border-accent text-accent' : 'border-control text-muted'
              }`}
            >
              {step.done ? <Icon name="check" width={14} height={14} /> : index + 1}
            </span>
            <span className="min-w-0 max-sm:sr-only">
              <span className={`block ${step.current ? 'font-semibold' : 'font-medium'} ${step.href ? '' : 'text-muted'}`}>{step.label}</span>
              {step.note && <span className="block text-xs text-muted">{step.note}</span>}
            </span>
          </>
        );
        return (
          <li key={step.key} aria-current={step.current ? 'step' : undefined}>
            {step.href ? (
              <Link href={step.href} className={box}>
                {content}
              </Link>
            ) : (
              <span className={box}>{content}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      <progress value={done} max={total} aria-label={label} className="block h-2 w-full appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent" />
    </div>
  );
}
