'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';

export interface ProviderKeyProps {
  /** `/api/v1/workspaces/:id` */
  base: string;
  provider: { id: string; displayName: string; kind: string; version: number; key: { lastFour: string | null; createdAt: string } | null };
  onChange: () => Promise<void>;
}

/** Write-only: the key goes to the server once and no response ever returns it. */
export function ProviderKeyField({ base, provider, onChange }: ProviderKeyProps) {
  const [error, setError] = useState('');
  const url = `${base}/providers/${provider.id}/credential`;

  if (provider.kind === 'ollama') return <p className="text-sm text-muted">This provider signs in on its own host and stores no key.</p>;

  async function revoke() {
    setError('');
    try {
      await api('DELETE', `${url}?version=${provider.version}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
    await onChange();
  }

  return (
    <div className="space-y-3">
      <p className="text-sm">
        {!provider.key
          ? 'No key is stored.'
          : `A key${provider.key.lastFour ? ` ending ${provider.key.lastFour}` : ''} was set on ${new Date(provider.key.createdAt).toLocaleDateString()}.`}
      </p>
      {/* A new version remounts the form, so the typed key leaves the page once it is stored. */}
      <Form
        key={provider.version}
        submit={provider.key ? 'Replace key' : 'Save key'}
        onSubmit={async ({ apiKey }) => {
          await api('PUT', url, { apiKey, version: provider.version });
          await onChange();
        }}
        secondary={
          provider.key && (
            <Button variant="secondary" aria-label={`Revoke key of ${provider.displayName}`} onClick={() => void revoke()}>
              Revoke key
            </Button>
          )
        }
      >
        <Field
          label={`API key for ${provider.displayName}`}
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={4096}
          hint="Real provider keys are not permitted yet. Enter a test value only."
        />
      </Form>
      <InlineError message={error} />
    </div>
  );
}
