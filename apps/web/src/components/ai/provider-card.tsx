'use client';

import { useState } from 'react';
import { ProviderKeyField } from '@/components/ai/provider-key';
import { ProviderTest } from '@/components/ai/provider-test';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import { ENDPOINT_KINDS, KIND_LABELS, destinationText, enableBlocker, statusOf, type Endpoint, type Provider } from '@/lib/ai-settings';
import { api } from '@/lib/api';

export function ProviderCard({ base, provider, endpoints, localOnly, onChange }: {
  base: string;
  provider: Provider;
  endpoints: Endpoint[];
  localOnly: boolean;
  onChange: () => Promise<void>;
}) {
  const [error, setError] = useState('');
  const [retiring, setRetiring] = useState(false);
  const url = `${base}/providers/${provider.id}`;
  const name = provider.displayName;
  const status = statusOf(provider);
  const blocker = enableBlocker(provider);
  const approved = endpoints.filter((endpoint) => endpoint.kind === provider.kind).map((endpoint) => endpoint.name);

  async function change(body: Record<string, unknown>) {
    setError('');
    try {
      await api('PATCH', url, body);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
    await onChange();
  }

  return (
    <Card title={name} description={KIND_LABELS[provider.kind] ?? provider.kind}>
      <div className="flex flex-wrap gap-2">
        <StatusPill {...status} />
        <StatusPill tone={provider.enabled ? 'info' : 'neutral'} label={provider.enabled ? 'Enabled' : 'Disabled'} />
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted">Data goes</dt>
        <dd>{destinationText(provider.destination, localOnly)}</dd>
        <dt className="text-muted">Last test</dt>
        <dd className="break-words">
          {provider.lastTestAt ? `${new Date(provider.lastTestAt).toLocaleString()} (task ${provider.lastTestId})` : 'Never tested'}
        </dd>
        <dt className="text-muted">Live validation</dt>
        <dd>{provider.validatedLiveAt ? `Passed a test on ${new Date(provider.validatedLiveAt).toLocaleDateString()}` : 'Not validated live'}</dd>
      </dl>

      {provider.destination && !provider.destination.acknowledged && (
        <div className="space-y-2 rounded-control border border-warning p-3 text-sm">
          <p>
            {provider.destination.location === 'local'
              ? 'Prompts and evidence will be sent to a server on this machine or your network.'
              : 'Prompts and evidence will leave your network and reach this provider.'}
          </p>
          <Button variant="secondary" aria-label={`Acknowledge destination of ${name}`}
            onClick={() => void change({ acknowledgeDestination: provider.destination!.location })}>
            Acknowledge destination
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {provider.enabled ? (
          <Button variant="secondary" aria-label={`Disable ${name}`} onClick={() => void change({ enabled: false })}>Disable</Button>
        ) : (
          <Button disabled={blocker !== null} aria-label={`Enable ${name}`} onClick={() => void change({ enabled: true })}>Enable</Button>
        )}
        <Button variant="secondary" aria-label={`Retire ${name}`} onClick={() => setRetiring(true)}>Retire…</Button>
        {!provider.enabled && blocker && <span className="text-muted">{blocker}</span>}
      </div>
      <InlineError message={error} />

      <ProviderTest base={base} provider={provider} onDone={onChange} />
      <ProviderKeyField base={base} provider={provider} onChange={onChange} />

      <Form submit="Save name" key={name} onSubmit={async ({ displayName }) => { await api('PATCH', url, { displayName }); await onChange(); }}>
        <Field label={`Name of ${name}`} name="displayName" defaultValue={name} maxLength={100} />
      </Form>

      {ENDPOINT_KINDS.has(provider.kind) && (
        <Choice label={`Endpoint of ${name}`} value={provider.endpointName ?? ''} disabled={provider.key !== null}
          hint={provider.key ? 'Revoke the key before changing the endpoint.' : 'Changing the endpoint disables the provider.'}
          onChange={(event) => event.target.value && void change({ endpointName: event.target.value })}>
          <option value="" disabled>Not set</option>
          {approved.map((endpoint) => (
            <option key={endpoint} value={endpoint}>{endpoint}</option>
          ))}
        </Choice>
      )}

      <Dialog open={retiring} title="Retire provider?" onClose={() => setRetiring(false)}>
        <p className="text-sm break-words">
          This deletes the key and the task routes of {name}. Its history is kept. Revoke the key at the provider too: copies can remain in backups.
        </p>
        <Form submit="Retire provider" variant="danger"
          secondary={<Button variant="secondary" onClick={() => setRetiring(false)}>Cancel</Button>}
          onSubmit={async ({ confirmName }) => {
            if (confirmName !== name) throw new Error('The name does not match');
            await api('DELETE', url);
            setRetiring(false);
            await onChange();
          }}>
          <Field label={`Type "${name}" to confirm`} name="confirmName" />
        </Form>
      </Dialog>
    </Card>
  );
}
