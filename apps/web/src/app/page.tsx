'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { PublicLayout } from '@/components/public-layout';
import { api, ApiError } from '@/lib/api';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { SECONDARY_TAGLINE, TAGLINE } from '@/lib/brand';

export default function Home() {
  const router = useRouter();
  const [state, setState] = useState<'loading' | 'home' | 'error'>('loading');
  const check = useCallback(async () => {
    setState('loading');
    try {
      if ((await api<{ required: boolean }>('GET', '/api/v1/setup')).required) return router.replace('/setup');
      try {
        await api('GET', '/api/v1/me');
        router.replace('/dashboard');
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
        setState('home');
      }
    } catch {
      setState('error');
    }
  }, [router]);
  useEffect(() => void check(), [check]);
  if (state !== 'home') {
    return (
      <main className="mx-auto max-w-md p-8">
        {state === 'error' ? <ErrorState message="The API is not reachable." onRetry={() => void check()} /> : <LoadingState />}
      </main>
    );
  }
  return (
    <PublicLayout title={TAGLINE} hero>
      <p className="text-lg">Discover business signals, qualify opportunities and manage sales outreach with AI agents you control.</p>
      <p className="font-semibold">{SECONDARY_TAGLINE}</p>
      <p className="text-sm text-muted">Open-source. Self-hosted. Human-approved.</p>
      <p><Link className="link-primary" href="/login">Sign in to this installation</Link></p>
      <p className="rounded-control border border-line p-3 text-sm">
        Pre-release, for evaluation with synthetic data. Campaign email reaches a local test server only, and no hosted AI provider has been verified.
      </p>
      <h2>How it works</h2>
      <ol className="grid gap-3 sm:grid-cols-3">
        {[
          ['1. Describe', 'Say what you sell and who you want to reach.'],
          ['2. Review', 'Look at each suggested lead with its evidence, and decide.'],
          ['3. Approve', 'Read every message and approve it before it can be sent.'],
        ].map(([title, text]) => (
          <li key={title} className="rounded-card border border-line bg-surface p-4 shadow-card">
            <p className="font-semibold">{title}</p>
            <p className="text-sm text-muted">{text}</p>
          </li>
        ))}
      </ol>
    </PublicLayout>
  );
}
