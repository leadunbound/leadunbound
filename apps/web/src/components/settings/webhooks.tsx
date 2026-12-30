'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Form } from '@/components/ui/form';
import { ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';

interface Endpoint { id: string; url: string; delivered: number; waiting: number; failed: number }
interface Data { items: Endpoint[]; enabled: boolean; available: boolean }

export function Webhooks() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}/webhook-endpoints`;
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [secret, setSecret] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<Data>('GET', base));
      setError('');
    } catch (e) {
      setData(undefined);
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  return <Card title="Outgoing webhooks" description="Signed events to your own systems. An event names a record by id; it carries no personal data.">
    {error ? <ErrorState message={`Could not load webhooks: ${error}`} onRetry={() => void load()} /> : !data ? <LoadingState label="Loading webhooks" /> : <>
      {!data.enabled && <p className="text-sm">Delivery is off on this server, so events wait. The operator switches it on with OUTBOUND_WEBHOOKS_ENABLED.</p>}
      <InlineError message={failure} />
      <ul aria-label="Webhook endpoints" className="space-y-2">
        {data.items.map((e) => (
          <li key={e.id} className="space-y-1 rounded-control border border-line p-3 text-sm">
            <p className="break-all">{e.url}</p>
            <p className="text-muted">{e.delivered} delivered · {e.waiting} waiting · {e.failed} failed (last 30 days)</p>
            <Button variant="secondary" aria-label={`Remove ${e.url}`} onClick={() => {
              setSecret('');
              void api('DELETE', `${base}/${e.id}`).then(load, (err: unknown) => setFailure(err instanceof Error ? err.message : 'Request failed'));
            }}>Remove</Button>
          </li>
        ))}
      </ul>
      {!data.available ? <p className="text-sm">This installation has no credential key, so no signing secret can be kept.</p> : (
        <Form submit="Add endpoint" onSubmit={async (values) => {
          const added = await api<{ secret: string }>('POST', base, { url: values.url });
          setSecret(added.secret);
          await load();
        }}>
          <Field label="HTTPS address" name="url" type="url" maxLength={2048} />
        </Form>
      )}
      <div role="status">
        {secret && <p className="rounded-control border border-line p-2 text-sm break-all">
          <span className="block text-muted">Signing secret, shown once</span>
          <span data-testid="endpoint-secret">{secret}</span>
        </p>}
      </div>
    </>}
  </Card>;
}
