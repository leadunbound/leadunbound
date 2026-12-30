'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field, Form } from '@/components/ui/form';
import { ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { BASES, eligibilityText, reasonText, words } from '@/lib/leads';

interface Recorded {
  id: string;
  basis: string;
  jurisdiction: string;
  policyVersion: number;
  decidedAt: string;
  expiresAt: string | null;
  withdrawnAt: string | null;
  consent: { agreed: string; method: string; proofReference: string } | null;
  evidenceRefs: string[];
}

/** The decision, what was recorded, and recording a permission. For Owners and Admins. */
export function Permission({ contactId }: { contactId: string }) {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/contacts/${encodeURIComponent(contactId)}`;
  const [decision, setDecision] = useState<{ result: string; reasons: string[] }>();
  const [items, setItems] = useState<Recorded[]>([]);
  const [basis, setBasis] = useState('');
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    try {
      const [decided, recorded] = await Promise.all([api<{ result: string; reasons: string[] }>('GET', `${url}/eligibility`), api<{ items: Recorded[] }>('GET', `${url}/permissions`)]);
      setDecision(decided);
      setItems(recorded.items);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  async function withdraw(id: string) {
    setActionError('');
    try {
      await api('POST', `${url}/permissions/${id}/withdraw`);
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <Card title="Eligibility and permission" description="Whether this person may be contacted. A legal basis for holding the data is not permission.">
      {error ? (
        <ErrorState message={`Could not load eligibility: ${error}`} onRetry={() => void load()} />
      ) : !decision ? (
        <LoadingState label="Loading eligibility" />
      ) : (
        <>
          <p role="status" className="text-sm">
            <strong>{eligibilityText(decision.result)}.</strong> {decision.reasons.map(reasonText).join(' ')}
          </p>
          <InlineError message={actionError} />
          {items.length === 0 ? (
            <p className="text-sm">No permission recorded.</p>
          ) : (
            <ul aria-label="Permissions" className="space-y-2 text-sm">
              {items.map((item) => (
                <li key={item.id} className="rounded-control border border-line p-2 break-words">
                  {words(item.basis)} under the {item.jurisdiction} policy, version {item.policyVersion}, recorded {new Date(item.decidedAt).toLocaleDateString()}
                  {item.expiresAt ? `, ends ${new Date(item.expiresAt).toLocaleDateString()}` : ''}
                  {item.withdrawnAt ? `, withdrawn ${new Date(item.withdrawnAt).toLocaleDateString()}` : ''}
                  {item.consent ? `. Consent to “${item.consent.agreed}” by ${item.consent.method}, proof ${item.consent.proofReference}` : ''}
                  {item.evidenceRefs.length ? `. Evidence: ${item.evidenceRefs.join('; ')}` : ''}
                  {!item.withdrawnAt && (
                    <div className="mt-1">
                      <Button variant="secondary" onClick={() => void withdraw(item.id)}>
                        Record withdrawal
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <details className="text-sm">
            <summary className="min-h-6 cursor-pointer font-medium">Record permission to email</summary>
            <p className="my-2">
              A{' '}
              <Link href="/settings/privacy" className="underline">
                policy for the contact’s country
              </Link>{' '}
              is needed first.
            </p>
            <Form
              submit="Record permission"
              onSubmit={async (data) => {
                await api('POST', `${url}/permissions`, {
                  channel: 'email',
                  basis,
                  evidenceRefs: data.reference ? [data.reference] : [],
                  ...(data.expiresOn ? { expiresOn: data.expiresOn } : {}),
                  ...(basis === 'consent' ? { consent: { agreed: data.agreed, textVersion: data.textVersion, agreedAt: data.agreedAt, method: data.method, proofReference: data.proofReference } } : {}),
                });
                await load();
              }}
            >
              <Choice label="Basis" value={basis} required onChange={(event) => setBasis(event.target.value)}>
                <option value="">Choose a basis</option>
                {BASES.map((value) => (
                  <option key={value} value={value}>
                    {words(value)}
                  </option>
                ))}
              </Choice>
              {basis === 'consent' && (
                <>
                  <Field label="What was agreed to" name="agreed" maxLength={500} />
                  <Field label="Version of the wording" name="textVersion" maxLength={100} />
                  <Field label="Date of consent" name="agreedAt" type="date" />
                  <Field label="How it was given" name="method" maxLength={200} />
                  <Field label="Proof reference" name="proofReference" maxLength={200} />
                </>
              )}
              <Field label="Evidence reference" name="reference" hint="Optional, such as an assessment number" maxLength={200} required={false} />
              <Field label="Last day it counts" name="expiresOn" type="date" hint="Optional" required={false} />
            </Form>
          </details>
        </>
      )}
    </Card>
  );
}
