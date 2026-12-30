/**
 * Where unsaved form text is kept: in the tab's session storage, under the sign-in session, the person and the
 * workspace. Signing out ends the session, so no tab writes where a later one reads.
 */
export type Store = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'draft.';
/** In local storage, which every tab shares. It holds no form text. */
export const SESSION_KEY = 'drafts.session';

export const draftKey = (session: string, userId: string, workspaceId: string, name: string): string => `${PREFIX}${session}.${userId}.${workspaceId}.${name}`;

const keysOf = (store: Store) => Array.from({ length: store.length }, (_, index) => store.key(index)).filter((key): key is string => key !== null);

/** Removes what belongs to another person or to an ended session. */
export function purgeDrafts(tab: Store, session: string, userId: string): void {
  const own = `${PREFIX}${session}.${userId}.`;
  for (const key of keysOf(tab)) if (key.startsWith(PREFIX) && !key.startsWith(own)) tab.removeItem(key);
}

export function removeDrafts(tab: Store): void {
  for (const key of keysOf(tab)) if (key.startsWith(PREFIX)) tab.removeItem(key);
}

/** On sign-out: this tab's drafts go now, and a new session starts, which other tabs purge to. */
export function endDrafts(shared: Store, tab: Store): void {
  shared.setItem(SESSION_KEY, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  removeDrafts(tab);
}
