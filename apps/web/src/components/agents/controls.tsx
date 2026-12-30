'use client';

import { useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ui/states';
import { actionsFor, blockedText, type Agent } from '@/lib/agents';
import { ApiError, api } from '@/lib/api';

/** Run, pause and resume. Whatever cannot be done now says why, and who can do it. */
export function Controls({ agent, inProgress = false, onChange }: { agent: Agent; inProgress?: boolean; onChange: () => Promise<void> }) {
  const { workspace } = useSession();
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { run, pause, resume } = actionsFor(agent, workspace.role, inProgress);
  const failed = agent.status === 'failed';
  const stopped = failed || agent.status === 'paused';

  async function send(path: 'run' | 'pause' | 'resume', body?: unknown) {
    setError('');
    setBusy(true);
    try {
      await api('POST', `/api/v1/workspaces/${workspace.id}/agents/${agent.id}/${path}`, body);
      setAcknowledged(false);
    } catch (e) {
      const known = e instanceof ApiError && blockedText(e.code) !== `${e.code.replaceAll('_', ' ')}.`;
      setError(known ? blockedText((e as ApiError).code) : e instanceof Error ? e.message : 'Request failed');
    } finally {
      // Also after a refusal: it may have been refused because the agent had changed.
      await onChange();
      setBusy(false);
    }
  }

  const main = stopped ? resume : run;
  const reason = agent.status === 'running' ? run.why : main.why;
  return (
    <div className="space-y-2 text-sm">
      {failed && resume.allowed && (
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-6 shrink-0" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
          <span>I have read why {agent.name} failed</span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {stopped ? (
          <Button aria-label={`Resume: ${agent.name}`} disabled={busy || !resume.allowed || (failed && !acknowledged)} onClick={() => void send('resume', failed ? { acknowledge: true } : undefined)}>
            Resume
          </Button>
        ) : (
          <Button aria-label={`Run now: ${agent.name}`} disabled={busy || !run.allowed} onClick={() => void send('run')}>
            Run now
          </Button>
        )}
        {pause.allowed && (
          <Button variant="secondary" aria-label={`Pause: ${agent.name}`} disabled={busy} onClick={() => void send('pause')}>
            Pause
          </Button>
        )}
      </div>
      {reason && <p className="break-words text-muted">{reason}</p>}
      <InlineError message={error} />
    </div>
  );
}
