'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DemoBadge, StatusPill } from '@/components/ui/status';
import { ErrorState } from '@/components/ui/states';
import { api } from '@/lib/api';

interface DemoJob {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  result?: { memberCount: number } | null;
}

const tones = { queued: 'neutral', running: 'info', succeeded: 'success', failed: 'danger' } as const;

export function DemoJobCard({ workspaceId }: { workspaceId: string }) {
  const [job, setJob] = useState<DemoJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run() {
    setBusy(true);
    setError('');
    try {
      let current = await api<DemoJob>('POST', `/api/v1/workspaces/${workspaceId}/jobs/demo`);
      setJob(current);
      for (let i = 0; i < 40 && !['succeeded', 'failed'].includes(current.status); i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        current = await api<DemoJob>('GET', `/api/v1/workspaces/${workspaceId}/jobs/${current.id}`);
        setJob(current);
      }
      if (current.status !== 'succeeded') setError('The job has not completed. Check that the worker is running.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Background job check" description="Counts this workspace's members in the worker. It checks the queue and does no sales work.">
      <div className="flex flex-wrap items-center gap-3">
        <DemoBadge />
        <Button onClick={run} disabled={busy}>
          {busy ? 'Running…' : 'Run demo job'}
        </Button>
        <div role="status">
          {job && (
            <span className="flex items-center gap-2 text-sm" data-testid="job-status">
              <StatusPill tone={tones[job.status]} label={job.status} />
              {job.result ? `Members counted: ${job.result.memberCount}` : ''}
            </span>
          )}
        </div>
      </div>
      {error && <ErrorState message={error} onRetry={run} />}
    </Card>
  );
}
