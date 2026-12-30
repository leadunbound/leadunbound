'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useSession } from '@/components/shell/session';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import type { Profile } from '@/lib/knowledge';

interface Knowledge {
  base: string;
  manage: boolean;
  profile: Profile;
  setProfile: (profile: Profile) => void;
  load: () => Promise<void>;
  change: (body: unknown) => Promise<void>;
}

const Context = createContext<Knowledge | null>(null);

export function useKnowledge(): Knowledge {
  const value = useContext(Context);
  if (!value) throw new Error('useKnowledge needs KnowledgeProvider');
  return value;
}

/** The company profile, shared by the website and entry cards. */
export function KnowledgeProvider({ children }: { children: ReactNode }) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [profile, setProfile] = useState<Profile>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setProfile(await api<Profile>('GET', `${base}/business-profile`));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  async function change(body: unknown) {
    setProfile(await api<Profile>('PATCH', `${base}/business-profile`, body));
  }

  if (error && !profile) return <ErrorState message={`Could not load company knowledge: ${error}`} onRetry={() => void load()} />;
  if (!profile) return <LoadingState label="Loading company knowledge" />;
  return <Context.Provider value={{ base, manage: workspace.role !== 'member', profile, setProfile, load, change }}>{children}</Context.Provider>;
}
