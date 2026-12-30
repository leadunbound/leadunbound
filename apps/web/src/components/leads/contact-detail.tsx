'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { link } from '@/components/leads/tabs';
import { Permission } from '@/components/leads/permission';
import { Qualifications } from '@/components/leads/qualification';
import { ScoreExplanation } from '@/components/leads/score';
import { Signals } from '@/components/leads/signals';
import { Decision } from '@/components/review/decision';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Form } from '@/components/ui/form';
import { ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { eligibilityText, personName, scoreText, words, type CompanyDetail, type ContactDetail } from '@/lib/leads';

type Removal = 'delete' | 'erase';

export function ContactScreen({ contactId }: { contactId: string }) {
  const { workspace } = useSession();
  const router = useRouter();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const url = `${base}/contacts/${encodeURIComponent(contactId)}`;
  const [contact, setContact] = useState<ContactDetail>();
  const [company, setCompany] = useState<CompanyDetail>();
  const [sources, setSources] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [removal, setRemoval] = useState<Removal>();

  const load = useCallback(async () => {
    setError('');
    try {
      const found = await api<ContactDetail>('GET', url);
      const [linked, held] = await Promise.all([
        found.companyId ? api<CompanyDetail>('GET', `${base}/companies/${found.companyId}`) : undefined,
        api<{ items: Array<{ id: string; name: string }> }>('GET', `${base}/sources`),
      ]);
      setCompany(linked);
      setSources(new Map(held.items.map((source) => [source.id, source.name])));
      setContact(found);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base, url]);
  useEffect(() => void load(), [load]);

  if (error) return <ErrorState message={`Could not load the contact: ${error}`} onRetry={() => void load()} />;
  if (!contact) return <LoadingState label="Loading the contact" />;
  const person = personName(contact);
  const unknown = (value: string | null) => value ?? 'Unknown';

  async function suppress() {
    setActionError('');
    setNotice('');
    try {
      await api('POST', `${base}/suppressions`, { kind: 'email', value: contact!.email });
      setNotice('The address is on the blocklist.');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  return (
    <>
      <Link href="/leads" className={link}>
        Back to contacts
      </Link>
      <h2 className="text-xl font-semibold break-words">{person}</h2>
      <Card title="Contact">
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          {[
            ['Email', unknown(contact.email)],
            ['Job title', unknown(contact.jobTitle)],
            ['Country', contact.country ? `${contact.country} (${contact.countrySource ?? 'source unknown'})` : unknown(contact.country)],
            ['Language', contact.language ? `${contact.language} (${contact.languageSource ?? 'source unknown'})` : unknown(contact.language)],
            ['Verification', words(contact.verification)],
            ['Score', workspace.role === 'member' ? 'Not shown' : scoreText(contact.score)],
            ['Identity of the person', 'Unknown'],
            ['Lists', contact.lists.map((list) => list.name).join(', ') || 'None'],
          ].map(([term, value]) => (
            <div key={term}>
              <dt className="text-muted">{term}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {workspace.role !== 'member' && (
        <>
          <Card title="Score" description="ICP fit, intent, recency and data quality. It is not verification or permission.">
            <ScoreExplanation score={contact.score ?? null} icp={contact.icp} />
          </Card>
          <Qualifications leadId={contact.id} />
        </>
      )}
      <Card title="Lead review" description="Approving a lead gives no permission to contact.">
        <Decision leadId={contact.id} review={contact.review} onDecided={load} />
      </Card>
      {workspace.role === 'member' ? (
        <Card title="Eligibility and permission">
          <p className="text-sm">{eligibilityText()}. Only owners and admins see and record permission.</p>
        </Card>
      ) : (
        <Permission key={`${contact.email}.${contact.country}`} contactId={contact.id} />
      )}
      <Card title="Company and evidence" description="The company is recorded apart from the person.">
        {company ? (
          <>
            <p className="text-sm break-words">
              <Link href={`/leads/companies/${company.id}`} className="font-medium underline">
                {company.name}
              </Link>
              : domain {unknown(company.domain)}, country {unknown(company.country)}
            </p>
            <Signals signals={company.signals} />
          </>
        ) : (
          <p className="text-sm">No company is recorded.</p>
        )}
      </Card>
      <Card title="Processing record and history" description={`First recorded as ${contact.firstOrigin}. Kept until ${new Date(contact.retentionUntil).toLocaleDateString()}.`}>
        <ul aria-label="Processing records" className="space-y-2 text-sm">
          {contact.processing.map((record) => (
            <li key={`${record.recordedAt}.${record.origin}.${record.basis}`} className="rounded-control border border-line p-2 break-words">
              {words(record.origin)} from {record.sourceId ? (sources.get(record.sourceId) ?? 'a source that no longer exists') : 'no recorded source'}, legal basis {words(record.basis)}, collected{' '}
              {new Date(record.collectedAt).toLocaleDateString()}, recorded {new Date(record.recordedAt).toLocaleString()}
            </li>
          ))}
          {contact.processing.length === 0 && <li>No processing record.</li>}
        </ul>
      </Card>
      <Card title="Delete and block">
        <InlineError message={actionError} />
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!contact.email} onClick={() => void suppress()}>
            Add address to blocklist
          </Button>
          {workspace.role !== 'member' && (
            <>
              <Button variant="danger" onClick={() => setRemoval('delete')}>
                Delete contact…
              </Button>
              <Button variant="danger" onClick={() => setRemoval('erase')}>
                Erase and keep blocked…
              </Button>
            </>
          )}
        </div>
        {workspace.role === 'member' && <p className="text-sm text-muted">Only an owner or admin can delete or erase a contact.</p>}
        {!contact.email && <p className="text-sm text-muted">There is no address to block.</p>}
      </Card>

      {removal && (
        <Dialog open title={removal === 'delete' ? 'Delete contact?' : 'Erase contact?'} onClose={() => setRemoval(undefined)}>
          <p className="text-sm break-words">
            {removal === 'delete'
              ? `${person} and the records about them are deleted. A later import can add them again.`
              : `${person} is deleted. Only a keyed hash of the address is kept, so they cannot be added again. That entry cannot be removed.`}
          </p>
          <Form
            variant="danger"
            submit={removal === 'delete' ? 'Delete permanently' : 'Erase permanently'}
            secondary={
              <Button variant="secondary" autoFocus onClick={() => setRemoval(undefined)}>
                Cancel
              </Button>
            }
            onSubmit={async (data) => {
              if (data.confirmation !== 'delete') throw new Error('Type delete to confirm');
              if (removal === 'delete') await api('DELETE', url);
              else await api('POST', `${url}/erasure`);
              router.push('/leads');
            }}
          >
            <Field label="Type delete to confirm" name="confirmation" autoComplete="off" />
          </Form>
        </Dialog>
      )}
    </>
  );
}
