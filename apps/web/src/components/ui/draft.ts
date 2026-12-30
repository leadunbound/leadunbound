'use client';

import { useCallback, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { SESSION_KEY, draftKey } from '@/lib/drafts';

/**
 * What was typed and not yet saved, kept in this browser tab only, so that moving to another step and back
 * does not lose it. The key carries the sign-in session, the person and the workspace. Cleared when saved,
 * on sign-out, and with the tab.
 */
export function useDraft<T>(name: string, initial: T) {
  const { me, workspace } = useSession();
  // Read once: a form left open after a sign-out elsewhere keeps writing under the ended session.
  const [session] = useState(draftSession);
  const key = draftKey(session, me.user.id, workspace.id, name);
  const [value, setValue] = useState<T>(() => readDraft<T>(key) ?? initial);
  /** A function is applied to the latest value, so two changes made at once both hold. */
  const set = useCallback(
    (next: T | ((held: T) => T)) => {
      setValue((held) => {
        const value = typeof next === 'function' ? (next as (held: T) => T)(held) : next;
        try {
          window.sessionStorage.setItem(key, JSON.stringify(value));
        } catch {
          // Kept for as long as the form stays open.
        }
        return value;
      });
    },
    [key],
  );
  const clear = useCallback(() => {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Nothing was kept.
    }
  }, [key]);
  /** Forgets the draft and shows `next`. */
  const reset = useCallback(
    (next: T) => {
      clear();
      setValue(next);
    },
    [clear],
  );
  return { value, set, clear, reset };
}

export function draftSession(): string {
  try {
    return window.localStorage.getItem(SESSION_KEY) ?? '0';
  } catch {
    return '0';
  }
}

function readDraft<T>(key: string): T | null {
  try {
    const held = window.sessionStorage.getItem(key);
    return held === null ? null : (JSON.parse(held) as T);
  } catch {
    return null;
  }
}
