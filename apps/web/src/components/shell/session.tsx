'use client';

import { createContext, useContext } from 'react';
import type { Me } from '@/lib/api';

export interface Session {
  me: Me;
  workspace: Me['workspaces'][number];
  reload: () => Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession needs the application shell');
  return session;
}
