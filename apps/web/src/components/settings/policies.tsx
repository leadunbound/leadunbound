'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Card } from '@/components/ui/card';
import { Field, Form } from '@/components/ui/form';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { BASES, words } from '@/lib/leads';

interface Policy {
  id: string;
  jurisdiction: string;
  version: number;
  permittedBases: string[];
  consentEvidenceRequired: boolean;
  legalReviewer: string | null;
  reviewedOn: string | null;
}

/** Eligibility policies, one per country, each change a new version (ELIGIBILITY.md). */
export function Policies() {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/eligibility-policies`;
  const [items, setItems] = useState<Policy[]>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Policy[] }>('GET', url)).items);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // The newest version of each country counts.
  const current = items?.filter((policy) => !items.some((other) => other.jurisdiction === policy.jurisdiction && other.version > policy.version));

  return (
    <Card title="Eligibility policies" description="Which bases permit email to people in a country. Without a policy with a recorded legal review, nobody there is eligible.">
      {error ? (
        <ErrorState message={`Could not load policies: ${error}`} onRetry={() => void load()} />
      ) : !current ? (
        <LoadingState label="Loading policies" />
      ) : current.length === 0 ? (
        <EmptyState title="No policies">Every contact stays unknown, which denies.</EmptyState>
      ) : (
        <ul aria-label="Eligibility policies" className="space-y-2 text-sm">
          {current.map((policy) => (
            <li key={policy.id} className="rounded-control border border-line p-2 break-words">
              {policy.jurisdiction}, version {policy.version}: {policy.permittedBases.map(words).join(', ') || 'no basis permitted'}
              {policy.consentEvidenceRequired ? ', evidence of consent required' : ''}.{' '}
              {policy.reviewedOn ? `Legal review by ${policy.legalReviewer} on ${new Date(policy.reviewedOn).toLocaleDateString()}` : 'No legal review recorded'}
            </li>
          ))}
        </ul>
      )}
      <details className="text-sm">
        <summary className="min-h-6 cursor-pointer font-medium">Add a policy version</summary>
        <div className="mt-2">
          <Form
            submit="Save policy"
            onSubmit={async (data) => {
              await api('POST', url, {
                jurisdiction: data.jurisdiction,
                channel: 'email',
                permittedBases: BASES.filter((basis) => data[basis] === 'on'),
                consentEvidenceRequired: data.consentEvidenceRequired === 'on',
                ...(data.legalReviewer ? { legalReviewer: data.legalReviewer } : {}),
                ...(data.reviewedOn ? { reviewedOn: data.reviewedOn } : {}),
              });
              await load();
            }}
          >
            <Field label="Country code" name="jurisdiction" maxLength={2} pattern="[A-Za-z]{2}" hint="Two letters, such as DE" />
            <fieldset className="space-y-1">
              <legend className="font-medium">Permitted bases</legend>
              {BASES.map((basis) => (
                <label key={basis} className="flex items-center gap-2">
                  <input type="checkbox" name={basis} className="size-6" />
                  {words(basis)}
                </label>
              ))}
            </fieldset>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="consentEvidenceRequired" className="size-6" />
              Require evidence of consent for every basis
            </label>
            <Field label="Legal reviewer" name="legalReviewer" maxLength={100} required={false} hint="Who reviewed this policy, with the date below" />
            <Field label="Review date" name="reviewedOn" type="date" required={false} />
          </Form>
        </div>
      </details>
    </Card>
  );
}
