/**
 * SF-12: how blocklist addresses and domains are spelled and hashed. Server only (node:crypto).
 * Spellings that reach the same mailbox are folded together; when in doubt an entry matches more, not less.
 */
import { createHmac } from 'node:crypto';
import { domainToASCII } from 'node:url';

export type SuppressionKind = 'email' | 'domain';

export function normalizeDomain(input: string): string | null {
  const given = input.normalize('NFKC').trim().replace(/\.$/, '');
  // Refused before conversion, which would silently drop or reinterpret some of these.
  if (!given || /[\s\p{C}@/\\:?#%]/u.test(given)) return null;
  const domain = domainToASCII(given).replace(/\.$/, '');
  return domain.length <= 253 && /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(domain) ? domain : null;
}

export function normalizeAddress(input: string): string | null {
  const given = input.normalize('NFKC').trim();
  const at = given.lastIndexOf('@');
  if (at < 1 || given.length > 320) return null;
  const local = given.slice(0, at);
  if (/[\s\p{C}@<>(),;:"\\[\]]/u.test(local)) return null;
  const domain = normalizeDomain(given.slice(at + 1));
  // Upper then lower case also folds letters that lower case alone keeps apart.
  return domain && `${local.toUpperCase().toLowerCase().normalize('NFKC')}@${domain}`;
}

/** A domain and each parent of at least two labels: an entry for a domain covers what is under it. */
export function domainAndParents(domain: string): string[] {
  const labels = domain.split('.');
  return labels.slice(0, -1).map((_label, index) => labels.slice(index).join('.'));
}

/** Bound to the workspace, so the same address cannot be matched across workspaces. */
export const suppressionHash = (key: string, workspaceId: string, kind: SuppressionKind, normalized: string): string =>
  createHmac('sha256', key).update(`${workspaceId}\n${kind}\n${normalized}`).digest('hex');

export const suppressionKeyId = (key: string): string => createHmac('sha256', key).update('osp-suppression-key-id').digest('hex').slice(0, 32);
