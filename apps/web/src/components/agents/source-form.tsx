'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from '@/components/shell/session';
import { useDraft } from '@/components/ui/draft';
import { Field, Form, TextArea } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { sourceStatus, type Agent, type Source } from '@/lib/agents';
import { api } from '@/lib/api';

export interface Objective {
  name: string;
  objective: string | null;
  sources: Array<{ sourceId: string; query?: string }>;
}

/** Name, objective and sources. A source that cannot be fetched can still be chosen, and says why it cannot. */
export function SourceForm({
  agent,
  submit,
  onSave,
  secondary,
  draft,
}: {
  agent?: Agent;
  submit: string;
  onSave: (input: Objective) => Promise<void>;
  secondary?: ReactNode;
  /** Set where the form can be left half filled: what was typed then comes back. */
  draft?: string;
}) {
  const { workspace } = useSession();
  const [sources, setSources] = useState<Source[]>();
  const [error, setError] = useState('');
  const initial = { name: agent?.name ?? '', objective: agent?.objective ?? '', chosen: agent?.sources.map((source) => source.sourceId) ?? [] };
  const [own, setOwn] = useState(initial);
  const kept = useDraft(draft ?? 'unused', initial);
  const state = draft ? kept.value : own;
  const update = draft ? kept.set : setOwn;
  const chosen: ReadonlySet<string> = new Set(state.chosen);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError('');
    api<{ items: Source[] }>('GET', `/api/v1/workspaces/${workspace.id}/sources`)
      .then((found) => setSources(found.items))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Request failed'));
  }, [workspace.id, attempt]);

  if (error) return <ErrorState message={`Could not load sources: ${error}`} onRetry={() => setAttempt(attempt + 1)} />;
  if (!sources) return <LoadingState label="Loading sources" />;

  return (
    <Form
      submit={submit}
      secondary={secondary}
      onSubmit={async (data) => {
        await onSave({
          name: data.name ?? '',
          objective: data.objective?.trim() || null,
          sources: sources
            .filter((source) => chosen.has(source.id))
            .map((source) => {
              const query = data[`query.${source.id}`]?.trim();
              return { sourceId: source.id, ...(query ? { query } : {}) };
            }),
        });
        kept.clear();
      }}
    >
      <Field label="Name" name="name" value={state.name} onChange={(event) => update({ ...state, name: event.target.value })} maxLength={100} />
      <TextArea label="Objective (optional)" name="objective" value={state.objective} onChange={(event) => update({ ...state, objective: event.target.value })} maxLength={1000} />
      <fieldset className="space-y-2 text-sm">
        <legend className="font-semibold">Sources</legend>
        {sources.length === 0 && (
          <EmptyState title="This workspace has no sources">You can save the agent without one and add it later. Owners and admins add sources in the{' '}
            <Link href="/settings/integrations" className="link-text">
              integration settings
            </Link>
            .
          </EmptyState>
        )}
        {sources.map((source) => {
          const status = sourceStatus(source);
          return (
            <div key={source.id} className="space-y-2 rounded-control border border-line p-3">
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  className="size-6 shrink-0"
                  checked={chosen.has(source.id)}
                  onChange={(event) => {
                    const others = state.chosen.filter((held) => held !== source.id);
                    update({ ...state, chosen: event.target.checked ? [...others, source.id] : others });
                  }}
                />
                <span className="min-w-0 break-words">{source.name}</span>
              </label>
              <p className="text-muted">{status.capability}</p>
              <p>Setup: {status.setup}</p>
              {source.kind === 'ted' && chosen.has(source.id) && (
                <Field
                  label={`Search query for ${source.name}`}
                  hint="Needed before the agent can run."
                  name={`query.${source.id}`}
                  defaultValue={agent?.sources.find((held) => held.sourceId === source.id)?.query ?? ''}
                  maxLength={1000}
                  required={false}
                />
              )}
            </div>
          );
        })}
      </fieldset>
    </Form>
  );
}
