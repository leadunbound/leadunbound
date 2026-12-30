'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ui/states';
import { failureReason, newIdempotencyKey, testBlocker, type Provider } from '@/lib/ai-settings';
import { api } from '@/lib/api';

interface Task {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
  requestId: string | null;
}

const POLL_MS = 1_000;
const pending = (task: Task | undefined) => task?.state === 'queued' || task?.state === 'running';

/** The worker makes the call; this only asks for it and follows the task. */
export function ProviderTest({ base, provider, onDone }: { base: string; provider: Provider; onDone: () => Promise<void> }) {
  const [model, setModel] = useState('');
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  const blocker = testBlocker(provider);

  useEffect(() => {
    if (!task || !pending(task)) return;
    const timer = setTimeout(async () => {
      try {
        const next = await api<Task>('GET', `${base}/ai/tasks/${task.id}`);
        setTask(next);
        if (!pending(next)) await done.current();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Request failed');
        setTask(undefined);
      }
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [base, task]);

  async function start(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const started = await api<Pick<Task, 'id' | 'state'>>('POST', `${base}/providers/${provider.id}/test`, { model }, { 'idempotency-key': newIdempotencyKey() });
      setTask({ error: null, requestId: null, ...started });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    try {
      await api('POST', `${base}/ai/tasks/${task!.id}/cancel`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <form onSubmit={start} className="space-y-2 text-sm">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 font-medium">
          {`Model to test on ${provider.displayName}`}
          <input
            className="mt-1 block min-h-9 w-full rounded-control border border-control bg-surface px-3 py-1.5 text-base font-normal text-fg"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            required
            maxLength={200}
            pattern="[A-Za-z0-9_.:\/@\-]+"
          />
        </label>
        <Button type="submit" variant="secondary" disabled={busy || pending(task) || blocker !== null} aria-label={`Test ${provider.displayName}`}>
          Test
        </Button>
        {pending(task) && (
          <Button variant="secondary" aria-label={`Cancel test of ${provider.displayName}`} onClick={() => void cancel()}>
            Cancel test
          </Button>
        )}
      </div>
      {blocker && <p className="text-muted">{blocker}</p>}
      <div role="status">
        {pending(task) && <p>Testing. You can leave this page.</p>}
        {task && !pending(task) && (
          <p className="break-words">
            {task.state === 'failed' ? `Test failed: ${failureReason(task.error ?? 'unknown')}.` : `Test ${task.state}.`}{' '}
            <span className="text-muted">{`Task ${task.id}${task.requestId ? `, provider request ${task.requestId}` : ''}`}</span>
          </p>
        )}
      </div>
      <InlineError message={error} />
    </form>
  );
}
