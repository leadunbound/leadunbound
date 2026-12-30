'use client';

import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { ChoiceCards } from '@/components/ui/choice-cards';
import { Choice, Field, Form } from '@/components/ui/form';
import { ENDPOINT_KINDS, newIdempotencyKey, type Endpoint } from '@/lib/ai-settings';
import { PROVIDER_CHOICES } from '@/lib/choices';
import { api } from '@/lib/api';

export function AddProvider({ base, endpoints, onAdded }: { base: string; endpoints: Endpoint[]; onAdded: () => Promise<void> }) {
  const [kind, setKind] = useState('openai_compatible');
  // Kept until a provider is created, so a repeated submit cannot create two.
  const [key, setKey] = useState(newIdempotencyKey);
  const approved = endpoints.filter((endpoint) => endpoint.kind === kind);

  return (
    <Card title="Add a provider" description="A new provider is disabled and sends nothing.">
      <Form
        submit="Add provider"
        key={key}
        onSubmit={async ({ displayName, endpointName }) => {
          await api('POST', `${base}/providers`, { kind, displayName, ...(endpointName ? { endpointName } : {}) }, { 'idempotency-key': key });
          setKey(newIdempotencyKey());
          await onAdded();
        }}
      >
        <ChoiceCards legend="Type" name="kind" choices={PROVIDER_CHOICES} value={kind} onChange={setKind} />
        <Field label="Name" name="displayName" maxLength={100} />
        {ENDPOINT_KINDS.has(kind) && (
          <Choice label="Endpoint" name="endpointName" defaultValue=""
            hint={approved.length ? 'Endpoints are approved by the server operator.' : 'The server operator has approved no endpoint of this type.'}>
            <option value="">Choose later</option>
            {approved.map(({ name, location }) => (
              <option key={name} value={name}>{`${name} (${location})`}</option>
            ))}
          </Choice>
        )}
      </Form>
      <p className="text-sm text-muted">A local CLI runner is not added here: it is paired under Local CLI runners. No CLI adapter is validated, and each stays disabled until its gates are met.</p>
    </Card>
  );
}
