'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { DEFAULT_ROUTE, TASK_LABELS, routeNote, type Provider, type Route } from '@/lib/ai-settings';
import { api } from '@/lib/api';

const control = 'mt-1 block w-full min-h-9 rounded-control border border-control bg-surface px-3 py-1.5 text-base text-fg';

function TaskRoute({ base, task, routes, providers, localOnly, onChange }: {
  base: string;
  task: string;
  routes: Route[];
  providers: Provider[];
  localOnly: boolean;
  onChange: () => Promise<void>;
}) {
  const route = routes.find((candidate) => candidate.task === task);
  const [providerId, setProviderId] = useState(route?.providerId ?? '');
  const [model, setModel] = useState(route?.model ?? '');
  const [error, setError] = useState('');
  const isDefault = task === DEFAULT_ROUTE;
  const label = isDefault ? 'Workspace default' : TASK_LABELS[task]!;
  const note = routeNote(task, routes, providers, localOnly);

  async function run(action: () => Promise<unknown>) {
    setError('');
    try {
      await action();
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <fieldset className="space-y-2 rounded-control border border-line p-3 text-sm">
      <legend className="px-1 font-medium">{label}</legend>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => api('PUT', `${base}/ai/routes/${task}`, { providerId, model }));
        }}
      >
        <div className="min-w-40 flex-1">
          <Choice label="Provider" required value={providerId} onChange={(event) => setProviderId(event.target.value)}>
            <option value="">{isDefault ? 'Choose a provider' : 'No override'}</option>
            {providers.map(({ id, displayName }) => (
              <option key={id} value={id}>{displayName}</option>
            ))}
          </Choice>
        </div>
        <label className="min-w-40 flex-1">
          Model
          <input className={control} required maxLength={200} pattern="[A-Za-z0-9_.:\/@\-]+" value={model}
            onChange={(event) => setModel(event.target.value)} />
        </label>
        <Button type="submit" variant="secondary" aria-label={`Save route for ${label}`}>Save</Button>
        {route && (
          <Button variant="secondary" aria-label={`Remove route for ${label}`}
            onClick={() => void run(async () => {
              await api('DELETE', `${base}/ai/routes/${task}`);
              setProviderId('');
              setModel('');
            })}>
            Remove
          </Button>
        )}
      </form>
      {note && <p className="text-muted">{note}</p>}
      <InlineError message={error} />
    </fieldset>
  );
}

export function Routing({ base, routes, providers, localOnly, onChange }: {
  base: string;
  routes: Route[];
  providers: Provider[];
  localOnly: boolean;
  onChange: () => Promise<void>;
}) {
  return (
    <Card title="Task routing" description="A task uses its own provider and model if set, otherwise the workspace default. There is no fallback.">
      {[DEFAULT_ROUTE, ...Object.keys(TASK_LABELS)].map((task) => {
        const route = routes.find((candidate) => candidate.task === task);
        return (
          <TaskRoute key={`${task}:${route?.providerId ?? ''}:${route?.model ?? ''}`} base={base} task={task} routes={routes}
            providers={providers} localOnly={localOnly} onChange={onChange} />
        );
      })}
    </Card>
  );
}
