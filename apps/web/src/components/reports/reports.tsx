'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Cell, Row, Table } from '@/components/ui/table';
import { api } from '@/lib/api';
import { share } from '@/lib/reports';

interface Report {
  messages: { sent: number; deliveryUnknown: number; notAccepted: number; blocked: number | null };
  replied: number;
  bounced: number;
  unsubscribed: number | null;
  contactsByFirstOrigin: { origin: string; count: number }[];
}
const ORIGINS: Record<string, string> = { manual: 'Added by hand', csv: 'Imported from CSV', webhook: 'Sent by a webhook' };

export function Reports() {
  const { workspace } = useSession();
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [data, setData] = useState<Report>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const query = new URLSearchParams(Object.entries(period).filter(([, value]) => value));
    try {
      setData(await api<Report>('GET', `/api/v1/workspaces/${workspace.id}/analytics${query.size ? `?${query}` : ''}`));
      setError('');
    } catch (e) {
      setData(undefined);
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [workspace.id, workspace.role, period]);
  useEffect(() => void load(), [load]);

  const rows: [string, number | null, string][] = !data ? [] : [
    ['Sent', data.messages.sent, 'Accepted by the mail server'],
    ['Delivery unknown', data.messages.deliveryUnknown, 'No clear answer; never resent, and in no rate'],
    ['Not accepted', data.messages.notAccepted, 'Confirmed not accepted'],
    ['Blocked before sending', data.messages.blocked, 'Stopped by a check'],
    ['Replied', data.replied, `${share(data.replied, data.messages.sent)} of sent`],
    ['Bounced', data.bounced, `${share(data.bounced, data.messages.sent)} of sent`],
    ['Unsubscribed', data.unsubscribed, data.unsubscribed === null ? '' : `${share(data.unsubscribed, data.messages.sent)} of sent`],
  ];

  return <div className="space-y-4">
    <Card title="Period" description="Messages first attempted on these days (UTC), with what is known about them now.">
      <div className="grid max-w-md grid-cols-2 gap-3">
        <Field label="From" type="date" required={false} value={period.from} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} />
        <Field label="To" type="date" required={false} value={period.to} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} />
      </div>
    </Card>
    {error ? <ErrorState message={`Could not load reports: ${error}`} onRetry={() => void load()} /> : !data ? <LoadingState label="Loading reports" /> : <>
      <Card title="Email" description="DEMO test mailbox. Opens and meetings are not tracked.">
        {Object.values(data.messages).every((n) => !n) ? <EmptyState title="Not enough data" /> : (
          <Table caption="Message results" columns={['Result', 'Messages', 'Meaning']}>
            {rows.filter(([, count]) => count !== null).map(([label, count, meaning]) => (
              <Row key={label}><Cell label="Result">{label}</Cell><Cell label="Messages">{count}</Cell><Cell label="Meaning">{meaning}</Cell></Row>
            ))}
          </Table>
        )}
      </Card>
      <Card title="Contacts by first origin" description="How each contact added in the period first arrived. Imports are not counted as discovered.">
        {!data.contactsByFirstOrigin.length ? <EmptyState title="Not enough data" /> : (
          <Table caption="Contacts by first origin" columns={['Origin', 'Contacts']}>
            {data.contactsByFirstOrigin.map((o) => (
              <Row key={o.origin}><Cell label="Origin">{ORIGINS[o.origin] ?? o.origin}</Cell><Cell label="Contacts">{o.count}</Cell></Row>
            ))}
          </Table>
        )}
      </Card>
    </>}
  </div>;
}
