'use client';

import { useId, useState, useSyncExternalStore, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Button } from './button';
import { InlineError } from './states';

const control = 'min-h-10 rounded-control border border-control bg-surface px-3 py-1.5 text-fg';

/** The browser's own reason, shown under the field from the first failed submit until it is put right. */
function useInvalid() {
  const [message, setMessage] = useState('');
  return {
    message,
    onInvalid: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => setMessage(event.currentTarget.validationMessage),
    onInput: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => message && setMessage(event.currentTarget.validity.valid ? '' : event.currentTarget.validationMessage),
  };
}

export function Field({ label, hint, ...props }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const { message, ...check } = useInvalid();
  const described = [hint && `${id}-hint`, message && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input id={id} aria-describedby={described || undefined} aria-invalid={message ? true : undefined} className={`mt-1 block w-full text-base ${control}`} required {...check} {...props} />
      {message && (
        <p id={`${id}-error`} className="mt-1 text-danger">
          {message}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export function Select({ options, className = '', ...props }: { options: readonly string[] } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`text-sm ${control} ${className}`} {...props}>
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

/** A labelled select; the hint describes it and is not part of its name. */
export function Choice({ label, hint, children, ...props }: { label: string; hint?: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <select id={id} aria-describedby={hint ? `${id}-hint` : undefined} className={`mt-1 block w-full ${control}`} {...props}>
        {children}
      </select>
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

const never = () => () => {};

/** Form wrapper with pending and error states. */
export function Form({
  submit,
  onSubmit,
  children,
  variant,
  secondary,
}: {
  submit: string;
  onSubmit: (data: Record<string, string>) => Promise<void>;
  children: ReactNode;
  variant?: 'primary' | 'danger';
  secondary?: ReactNode;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // False on the server and until the page's scripts run. A form sent before then is sent by the browser itself.
  const ready = useSyncExternalStore(never, () => true, () => false);
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    try {
      await onSubmit(Object.fromEntries(new FormData(form)) as Record<string, string>);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form method="post" onSubmit={handle} className="max-w-2xl space-y-3">
      {children}
      <InlineError message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={variant} disabled={busy || !ready}>
          {busy ? 'Working…' : submit}
        </Button>
        {secondary}
      </div>
    </form>
  );
}

export function TextArea({ label, hint, ...props }: { label: string; hint?: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <textarea id={id} aria-describedby={hint ? `${id}-hint` : undefined} rows={3} className={`mt-1 block w-full text-base ${control}`} {...props} />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
