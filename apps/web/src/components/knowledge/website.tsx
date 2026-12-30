'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useKnowledge } from '@/components/knowledge/profile';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useDraft } from '@/components/ui/draft';
import { Field, Form } from '@/components/ui/form';
import { InlineError, Notice } from '@/components/ui/states';
import { DEFAULT_ROUTE, routeProblem, type Provider, type Route } from '@/lib/ai-settings';
import { ApiError, api } from '@/lib/api';
import { isPending, problemText, statements, type AnalysisOutput } from '@/lib/knowledge';

interface Task {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
  noHistory: boolean;
  output: AnalysisOutput | null;
}

const POLL_MS = 1_000;
const message = (e: unknown) => (e instanceof ApiError ? (e.code.startsWith('no_') || e.code === 'provider_disabled' || e.code === 'fetch_not_ready' ? problemText(e.code) : e.message) : 'Request failed');

/** `providerHref` is where this screen sends someone who still has to set up a provider. */
export function Website({ providerHref = '/settings/ai' }: { providerHref?: string }) {
  const { base, manage, profile, load, change } = useKnowledge();
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const address = useDraft<string | null>('website', null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  /** Set by "Analyse website": the analysis follows the read without a second click. */
  const chain = useRef(false);
  const analysis = profile.analysis;
  const reading = isPending(analysis?.status);
  const taskId = analysis?.taskId;

  const follow = useCallback(
    async (id: string) => {
      try {
        setTask(await api<Task>('GET', `${base}/ai/tasks/${id}`));
      } catch (e) {
        setError(message(e));
      }
    },
    [base],
  );

  const analyse = useCallback(
    async (fetchId: string) => {
      setError('');
      try {
        await api('POST', `${base}/business-profile/analyze`, { fetchId });
        await load();
      } catch (e) {
        setError(message(e));
      }
    },
    [base, load],
  );

  useEffect(() => {
    if (!reading) return;
    // An interval, so one failed request does not end the polling.
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [reading, load]);

  useEffect(() => {
    if (!chain.current || reading || !analysis) return;
    chain.current = false;
    if (analysis.status === 'succeeded' && !analysis.taskId) void analyse(analysis.fetchId);
  }, [analysis, reading, analyse]);

  useEffect(() => {
    if (!manage || !taskId) return void setTask(undefined);
    if (task?.id !== taskId) return void follow(taskId);
    if (!isPending(task.state)) return;
    const timer = setInterval(() => void follow(taskId), POLL_MS);
    return () => clearInterval(timer);
  }, [manage, taskId, task, follow]);

  async function read() {
    setError('');
    setBusy(true);
    setTicked(new Set());
    try {
      await api('POST', `${base}/business-profile/analyze`, {});
      chain.current = true;
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    try {
      await api('POST', `${base}/ai/tasks/${taskId}/cancel`);
    } catch (e) {
      setError(message(e));
    }
  }

  async function accept(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await change({ accept: { taskId, fields: [...ticked] } });
      setTicked(new Set());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const found = task?.output ? statements(task.output, profile.entries) : null;

  return (
    <Card title="Company website" description="Your own company's website. Analysing it sends its text to your AI provider; nothing is saved until you accept it.">
      <Form
        submit="Save website"
        variant="primary"
        onSubmit={async ({ website }) => {
          await change({ website: website?.trim() || null });
          address.reset(null);
        }}
      >
        <Field label="Website address" name="website" type="url" value={address.value ?? profile.website ?? ''} onChange={(event) => address.set(event.target.value)} required={false} placeholder="https://example.com" />
      </Form>

      {manage && <AnalysisSetup base={base} href={providerHref} />}
      {!manage && <p className="text-sm text-muted">Only owners and admins can analyse the website. You can add and edit entries below.</p>}
      {manage && (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy || reading || isPending(task?.state) || !profile.website} onClick={() => void read()}>
              Analyse website
            </Button>
            {analysis?.status === 'succeeded' && !analysis.taskId && (
              <Button variant="secondary" disabled={busy} onClick={() => void analyse(analysis.fetchId)}>
                Analyse the text already read
              </Button>
            )}
            {isPending(task?.state) && (
              <Button variant="secondary" onClick={() => void cancel()}>
                Cancel analysis
              </Button>
            )}
          </div>
          {!profile.website && <p className="text-muted">Save a website address first, or add entries by hand.</p>}
          <div role="status">
            {reading && <p>Reading the website. You can leave this page.</p>}
            {isPending(task?.state) && <p>Analysing the text. You can leave this page.</p>}
          </div>
          {analysis?.status === 'failed' && (
            <p role="alert" className="break-words text-danger">
              Could not read the website: {problemText(analysis.error ?? 'unknown')} <span className="text-muted">{`Job ${analysis.fetchId}`}</span>
            </p>
          )}
          {task?.state === 'failed' && (
            <p role="alert" className="break-words text-danger">
              Analysis failed: {problemText(task.error ?? 'unknown')} <span className="text-muted">{`Task ${task.id}`}</span>
            </p>
          )}
          {task?.state === 'succeeded' && !found && (
            <p className="text-muted">
              {task.noHistory
                ? 'This workspace keeps no AI history, so results cannot be accepted. Add entries by hand.'
                : 'The result of this analysis is no longer kept. Analyse the website again.'}
            </p>
          )}
        </div>
      )}
      <InlineError message={error} />

      {manage && found && !task?.noHistory && (
        <form onSubmit={accept} className="space-y-3 text-sm" aria-label="Proposed from the website">
          <fieldset className="space-y-2">
            <legend className="font-medium">Proposed from the website (not saved)</legend>
            {found.map((statement) => (
              <label key={statement.field} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="size-6 shrink-0"
                  disabled={!statement.offered}
                  checked={statement.offered && ticked.has(statement.field)}
                  onChange={(event) => {
                    const next = new Set(ticked);
                    if (event.target.checked) next.add(statement.field);
                    else next.delete(statement.field);
                    setTicked(next);
                  }}
                />
                <span className="min-w-0 break-words">
                  <span className="font-medium">{statement.label}</span>
                  {statement.value && `: ${statement.value}`} <span className="block text-muted">{statement.note}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Button type="submit" disabled={busy || !found.some((statement) => statement.offered && ticked.has(statement.field))}>
            Save selected
          </Button>
        </form>
      )}
    </Card>
  );
}

/** Says before the attempt what an analysis still needs. The server decides when one is asked for. */
function AnalysisSetup({ base, href }: { base: string; href: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void Promise.all([
      api<{ items: Provider[]; localOnly: boolean }>('GET', `${base}/providers`),
      api<{ items: Route[] }>('GET', `${base}/ai/routes`),
    ]).then(
      ([providers, routes]) => {
        const route = routes.items.find(({ task }) => task === 'analyzeBusiness') ?? routes.items.find(({ task }) => task === DEFAULT_ROUTE);
        setProblem(routeProblem(route, providers.items, providers.localOnly));
      },
      // Unknown: the analysis itself still says why it is refused.
      () => setProblem(null),
    );
  }, [base]);
  if (!problem) return null;
  return (
    <Notice>
      <p>Analysing a website needs an AI provider that is enabled and chosen for this task. None is ready. Real provider keys are not permitted yet, so only a local provider on an operator-approved endpoint can be used.</p>
      <p>What you typed here is kept. You can also type your company information instead.</p>
      <Link href={href} className="link-text">
        Set up an AI provider
      </Link>
    </Notice>
  );
}
