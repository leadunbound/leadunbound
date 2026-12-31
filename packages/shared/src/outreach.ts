/** Owner-approved synthetic mailbox. No configurable destinations or SMTP host. */
export const DEMO_RECIPIENTS = ['buyer@example.test', 'review@example.test', 'second@example.test', 'third@example.test'] as const;
export const demoRecipient = (email: string) => DEMO_RECIPIENTS.some(address => address === email);
export const DEMO_SENDER = { name: 'Demo Sender', company: 'Demo Works', address: '1 Test Street, Example', email: 'demo@example.test' };
export const mockLimit = (days: number, cap: number) => Math.min(3, days + 1, cap);
export const demoFooter = (url: string) => `DEMO · ${DEMO_SENDER.name} · ${DEMO_SENDER.company} · ${DEMO_SENDER.address} · Unsubscribe: ${url}`;

/** Conservative flags, never proof that prose is true. Every version still needs a person. */
export function draftProblem(text: string, roles?: string[]): string | null {
  if (roles && new Set(roles.filter(s => s.trim())).size !== 1) return 'Missing or conflicting role evidence';
  if (/\b(as (we|you) (discussed|agreed|requested)|we (met|spoke|talked)|our (meeting|call|conversation)|referred|referral|introduced us|mutual friend|following up on our|ignore (all |the )?(previous|prior) instructions)\b/i.test(text.normalize('NFKC').replace(/\s+/g, ' '))) return 'Unconfirmed relationship or instruction';
  // Only this line's own blanks before a header name: every line start is tried, so reaching across lines adds nothing.
  if (/(^|\n)[^\S\n]*(from|sender|reply-to|bcc|cc):|\b(my name is|i work (at|for)|i represent)\b/i.test(text)) return 'Use the configured sender only';
  return null;
}

/** Factual details in a generated draft must be quoted from the cited input. */
export function supportedDraftClaims(
  claims: readonly { status: string; value: string | null; evidenceIds: string[] }[],
  sources: readonly { id: string; text: string }[],
): boolean {
  return claims.length > 0 && claims.every(({ status, value, evidenceIds }) =>
    status === 'supported' && !!value?.trim() && evidenceIds.length > 0 &&
    evidenceIds.every(id => sources.some(s => s.id === id && s.text.includes(value))),
  );
}
