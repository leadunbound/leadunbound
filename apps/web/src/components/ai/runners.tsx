'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';
import { words } from '@/lib/leads';

interface Runner {
  id: string;
  name: string;
  online: boolean;
  revokedAt: string | null;
  revokeReason: string | null;
  adapters: Array<{ id: string; adapterId: string; cliVersion: string; imageDigest: string; enabled: boolean; signInExpired: boolean }>;
}

/** Local CLI runners (ADR-036). A new one is disabled until a person records that its gates are met. */
export function Runners({ base, onChange }: { base: string; onChange: () => Promise<void> }) {
  const [items, setItems] = useState<Runner[]>();
  const [code, setCode] = useState<{ code: string; expiresAt: string }>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Runner[] }>('GET', `${base}/runners`)).items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  async function run(action: () => Promise<unknown>) {
    setError('');
    try {
      await action();
      await load();
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <Card title="Local CLI runners" description="A runner is a program you run yourself. It sends each task to your own CLI in a closed container. Prompts then go to whatever that CLI talks to.">
      <InlineError message={error} />
      <Button variant="secondary" onClick={() => void run(async () => setCode(await api('POST', `${base}/runners/pairing-codes`)))}>
        Make a pairing code
      </Button>
      {code && (
        <p role="status" className="text-sm break-all">
          Pairing code <code className="font-mono font-medium">{code.code}</code>, shown once, valid until {new Date(code.expiresAt).toLocaleTimeString()}.
        </p>
      )}
      <ul aria-label="Runners" className="space-y-3 text-sm">
        {items?.map((runner) => (
          <li key={runner.id} className="space-y-2 rounded-control border border-line p-3 break-words">
            <p className="font-medium">
              {runner.name}: {runner.revokedAt ? `revoked (${words(runner.revokeReason ?? '')})` : runner.online ? 'online' : 'offline'}
            </p>
            {runner.adapters.map((adapter) => (
              <div key={adapter.id} className="space-y-2">
                <p className="break-all">
                  {words(adapter.adapterId)}, version {adapter.cliVersion}, image {adapter.imageDigest.slice(0, 19)}: {adapter.enabled ? 'enabled' : 'disabled'}
                </p>
                {adapter.signInExpired && (
                  <p role="status" className="font-medium">
                    Blocked: sign-in expired. Sign in to the CLI again on the runner host, then send a new task.
                  </p>
                )}
                {!runner.revokedAt &&
                  (adapter.enabled ? (
                    <Button variant="secondary" onClick={() => void run(() => api('PUT', `${base}/runners/${runner.id}/adapters/${adapter.id}`, { enabled: false }))}>
                      Disable
                    </Button>
                  ) : adapter.adapterId === 'custom' ? (
                    <Form
                      submit="Enable"
                      onSubmit={async (data) => {
                        await api('PUT', `${base}/runners/${runner.id}/adapters/${adapter.id}`, { enabled: true, gateEvidence: data.gateEvidence });
                        await load();
                        await onChange();
                      }}
                    >
                      <Field label="Gate evidence" hint="Where and when the isolation tests passed for this image on this host, and your authority to use the CLI." name="gateEvidence" minLength={10} maxLength={1000} />
                    </Form>
                  ) : (
                    <p>This adapter has not met its gates and cannot be enabled.</p>
                  ))}
              </div>
            ))}
            {!runner.revokedAt && (
              <Button variant="danger" aria-label={`Revoke ${runner.name}`} onClick={() => void run(() => api('DELETE', `${base}/runners/${runner.id}`))}>
                Revoke
              </Button>
            )}
          </li>
        ))}
        {items?.length === 0 && <li>No runner is paired.</li>}
      </ul>
    </Card>
  );
}
