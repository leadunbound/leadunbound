'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';
import { words } from '@/lib/leads';

const FIELDS = ['industry', 'company_type', 'company_size'] as const;

interface Held {
  facts: Array<{ field: string; value: string; sourceUrl: string; recordedAt: string }>;
  fetch: { status: string; error: string | null; url: string | null; retrievedAt: string | null; pages: Array<{ id: string; text: string }> } | null;
  budget: { used: number; limit: number };
}

/** What a person recorded about the company, each with its page and date, and the website on request. */
export function CompanyFacts({ companyId }: { companyId: string }) {
  const { workspace } = useSession();
  const url = `/api/v1/workspaces/${workspace.id}/companies/${encodeURIComponent(companyId)}`;
  const manage = workspace.role !== 'member';
  const [held, setHeld] = useState<Held>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setHeld(await api<Held>('GET', `${url}/enrichment`));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <Card title="Company facts" description="Recorded by a person, each with the page it came from. What is not recorded is unknown.">
      <InlineError message={error} />
      <dl className="space-y-2 text-sm">
        {FIELDS.map((field) => {
          const fact = held?.facts.find((one) => one.field === field);
          return (
            <div key={field}>
              <dt className="text-muted">{words(field)}</dt>
              <dd className="break-words">
                {fact ? (
                  <>
                    {fact.value}, recorded {new Date(fact.recordedAt).toLocaleDateString()} from{' '}
                    <a href={fact.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
                      {fact.sourceUrl}
                    </a>
                    {manage && (
                      <Button variant="secondary" className="ml-2" aria-label={`Remove ${words(field)}`} onClick={() => void run(() => api('DELETE', `${url}/facts/${field}`))}>
                        Remove
                      </Button>
                    )}
                  </>
                ) : (
                  'Unknown'
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {manage && (
        <>
          <Form
            submit="Record fact"
            onSubmit={async (data) => {
              await api('PUT', `${url}/facts/${data.field}`, { value: data.value, sourceUrl: data.sourceUrl });
              await load();
            }}
          >
            <Choice label="Fact" name="field">
              {FIELDS.map((field) => (
                <option key={field} value={field}>
                  {words(field)}
                </option>
              ))}
            </Choice>
            <Field label="Value" name="value" maxLength={100} />
            <Field label="Page it came from" name="sourceUrl" type="url" maxLength={2000} />
          </Form>
          <h3 className="text-base font-semibold">Company website</h3>
          <p className="text-sm">
            {held?.budget.limit ? `${held.budget.used} of ${held.budget.limit} website reads used today.` : 'Reading company websites is off on this server.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={!held?.budget.limit} onClick={() => void run(() => api('POST', `${url}/enrichment`))}>
              Read the company website
            </Button>
            <Button variant="secondary" onClick={() => void load()}>
              Refresh website status
            </Button>
          </div>
          {held?.fetch && (
            <div className="space-y-2 text-sm">
              <p>
                Last read: {words(held.fetch.status)}
                {held.fetch.error ? ` (${words(held.fetch.error)})` : ''}
                {held.fetch.retrievedAt ? `, ${new Date(held.fetch.retrievedAt).toLocaleString()}` : ''}
              </p>
              {held.fetch.pages.map((page) => (
                <details key={page.id}>
                  <summary className="min-h-6 cursor-pointer font-medium break-words">Text of {held.fetch!.url}</summary>
                  <p className="mt-2 max-h-64 overflow-auto break-words whitespace-pre-wrap" tabIndex={0}>
                    {page.text}
                  </p>
                </details>
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
