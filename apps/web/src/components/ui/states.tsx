import type { ReactNode } from 'react';
import { Button } from './button';
import { Icon } from './icons';

export function LoadingState({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="space-y-2 py-2">
      <span className="sr-only">{label}…</span>
      {['w-1/3', 'w-full', 'w-2/3'].map((width) => (
        <div key={width} aria-hidden="true" className={`h-4 animate-pulse rounded bg-line ${width}`} />
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-control border border-dashed border-control bg-canvas px-4 py-6 text-center text-sm">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-muted">{children}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="space-y-2 rounded-control border border-danger p-4 text-sm">
      <p className="flex items-center gap-2 font-medium text-danger">
        <Icon name="alert" />
        {message}
      </p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function InlineError({ message }: { message: string }) {
  return message ? (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  ) : null;
}

/** A restriction or safety fact a person should read before acting. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2 rounded-control border border-line bg-accent-soft p-3 text-sm">
      <span className="shrink-0 text-accent">
        <Icon name="info" />
      </span>
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}
