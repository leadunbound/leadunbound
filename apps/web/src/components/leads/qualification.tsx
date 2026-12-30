'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';
import { words } from '@/lib/leads';

interface Claim {
  status: string;
  value: string | null;
  evidenceIds: string[];
}
interface Qualification {
  id: string;
  icpId: string;
  icpVersion: number;
  state: string;
  error: string | null;
  claims: { fit: Claim; intent: Claim; reasons: Claim[] } | null;
  createdAt: string;
}

const EVIDENCE: Record<string, string> = { 'job-title': 'job title', 'company-country': 'company country', 'company-industry': 'company industry', 'company-type': 'company type', 'company-size': 'company size' };
const cited = (ids: string[]) => ids.map((id) => EVIDENCE[id] ?? (id.startsWith('signal-') ? 'a signal of the company' : id)).join(', ');
const claimText = (claim: Claim) => `${claim.value ?? words(claim.status)} (${claim.status}${claim.evidenceIds.length ? `: ${cited(claim.evidenceIds)}` : ''})`;

/** What a model said about the lead, each claim with what it cites. It changes no score, review or eligibility. */
export function Qualifications({ leadId }: { leadId: string }) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const url = `${base}/leads/${leadId}/qualifications`;
  const [items, setItems] = useState<Qualification[]>();
  const [icps, setIcps] = useState<Array<{ id: string; name: string }>>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Qualification[] }>('GET', url)).items);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => {
    void load();
    void api<{ items: Array<{ id: string; name: string }> }>('GET', `${base}/icps`)
      .then((held) => setIcps(held.items))
      .catch(() => setIcps([]));
  }, [base, load]);

  return (
    <Card title="AI qualification" description="Claims from a model, shown with their evidence. No name or email address is sent, and nothing here gives permission to contact.">
      <InlineError message={error} />
      <ul aria-label="Qualifications" className="space-y-2 text-sm">
        {items?.map((item) => (
          <li key={item.id} className="rounded-control border border-line p-2 break-words">
            <p className="font-medium">
              {icps.find((icp) => icp.id === item.icpId)?.name ?? 'ICP'} version {item.icpVersion}, {new Date(item.createdAt).toLocaleString()}: {item.claims ? 'answered' : words(item.state)}
              {item.error ? ` (${words(item.error)})` : ''}
            </p>
            {item.claims && (
              <>
                <p>Fit: {claimText(item.claims.fit)}</p>
                <p>Intent: {claimText(item.claims.intent)}</p>
                {item.claims.reasons.map((reason, index) => (
                  <p key={index}>Reason: {claimText(reason)}</p>
                ))}
              </>
            )}
          </li>
        ))}
        {items?.length === 0 && <li>Not asked yet.</li>}
      </ul>
      {icps.length === 0 ? (
        <p className="text-sm">Add an ideal customer profile under Company knowledge first.</p>
      ) : (
        <Form
          submit="Ask for a qualification"
          onSubmit={async (data) => {
            await api('POST', url, { icpId: data.icpId }, { 'idempotency-key': crypto.randomUUID() });
            await load();
          }}
        >
          <Choice label="Ideal customer profile" name="icpId">
            {icps.map((icp) => (
              <option key={icp.id} value={icp.id}>
                {icp.name}
              </option>
            ))}
          </Choice>
        </Form>
      )}
      <Button variant="secondary" onClick={() => void load()}>
        Refresh qualifications
      </Button>
    </Card>
  );
}
