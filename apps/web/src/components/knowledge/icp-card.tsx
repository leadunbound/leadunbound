'use client';

import { useState } from 'react';
import { IcpEditor } from '@/components/knowledge/icp-editor';
import { Proposal } from '@/components/knowledge/proposal';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineError } from '@/components/ui/states';
import { newIdempotencyKey } from '@/lib/ai-settings';
import { ApiError, api } from '@/lib/api';
import { diffCriteria, isPending, problemText, summary, type Icp, type IcpCriteria } from '@/lib/knowledge';

interface Version {
  version: number;
  criteria: IcpCriteria;
  source: 'entered' | 'proposal';
  createdAt: string;
}

export function IcpCard({ base, manage, icp, onChange }: { base: string; manage: boolean; icp: Icp; onChange: () => Promise<void> }) {
  /** The version the editor was opened on, so a change by someone else is noticed. */
  const [editing, setEditing] = useState<Icp>();
  const [versions, setVersions] = useState<Version[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const url = `${base}/icps/${icp.id}`;
  const lines = summary(icp.criteria);

  async function run(action: () => Promise<void>) {
    setError('');
    try {
      await action();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      if (code === 'no_route' || code === 'provider_disabled') setError(problemText(code));
      else if (code === 'proposal_unavailable') setError('This workspace keeps no AI history, so suggestions cannot be used. Edit the ICP by hand.');
      else setError(e instanceof Error ? e.message : 'Request failed');
    }
  }

  const showVersions = () => run(async () => setVersions((await api<{ items: Version[] }>('GET', `${url}/versions`)).items));
  const suggest = () =>
    run(async () => {
      setNotice('');
      await api('POST', `${url}/proposals`, undefined, { 'idempotency-key': newIdempotencyKey() });
      await onChange();
    });

  return (
    <Card title={icp.name} description={`Version ${icp.version}`}>
      {editing ? (
        <IcpEditor
          label={`Edit ${icp.name}`}
          name={editing.name}
          criteria={editing.criteria}
          onSave={async (name, criteria) => {
            await api('POST', `${url}/versions`, { baseVersion: editing.version, name, criteria });
            setEditing(undefined);
            setVersions(undefined);
            setNotice('');
            await onChange();
          }}
          onCancel={() => {
            setEditing(undefined);
            void onChange();
          }}
        />
      ) : (
        <>
          {lines.length ? (
            <ul className="space-y-1 text-sm">
              {lines.map((line) => (
                <li key={line} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No criteria yet, so every match is unknown.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" aria-label={`Edit ${icp.name}`} onClick={() => setEditing(icp)}>
              Edit
            </Button>
            <Button variant="secondary" aria-expanded={versions !== undefined} aria-label={`Versions of ${icp.name}`} onClick={() => (versions ? setVersions(undefined) : void showVersions())}>
              Versions
            </Button>
            {manage && (
              <Button variant="secondary" aria-label={`Suggest changes to ${icp.name}`} disabled={isPending(icp.proposal?.status)} onClick={() => void suggest()}>
                Suggest changes
              </Button>
            )}
          </div>
        </>
      )}
      <InlineError message={error} />
      <div role="status" className="text-sm">
        {notice && <p className="break-words">{notice}</p>}
      </div>

      {versions && (
        <ol className="space-y-2 text-sm" aria-label={`Version history of ${icp.name}`}>
          {versions.map((version, index) => {
            const before = versions[index + 1];
            const changes = before ? diffCriteria(before.criteria, version.criteria) : null;
            return (
              <li key={version.version} className="rounded-control border border-line p-3">
                <p className="font-medium">
                  Version {version.version}, {version.source === 'proposal' ? 'accepted suggestion' : 'entered by a person'}, {new Date(version.createdAt).toLocaleString()}
                </p>
                <ul>
                  {(changes ? changes.map((change) => `${change.change === 'added' ? 'Added' : 'Removed'} ${change.text}`) : summary(version.criteria)).map((line) => (
                    <li key={line} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      )}

      {manage && icp.proposal && !editing && (
        <Proposal
          key={icp.proposal.id}
          base={base}
          icp={icp}
          proposal={icp.proposal}
          onDone={async (message) => {
            setNotice(message);
            setVersions(undefined);
            await onChange();
          }}
        />
      )}
    </Card>
  );
}
