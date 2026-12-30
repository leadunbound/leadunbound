/** P06, CR-002 N18 and N19: what a reply means, decided without a model. */
export const REPLY_LABELS = ['interested', 'not_interested', 'unsubscribe', 'neutral', 'out_of_office', 'bounce', 'uncertain'] as const;
export type ReplyLabel = (typeof REPLY_LABELS)[number];

/** Where an earlier message starts inside a reply. Ours carries an unsubscribe link, which is not the recipient's wish. */
const QUOTE = /^(>|-{2,}\s*(original|forwarded) message|on .{0,200}\bwrote:\s*$|from:\s|DEMO · .*Unsubscribe:)/i;

export function newText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const end = lines.findIndex((line) => QUOTE.test(line.trim()));
  return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim();
}

/** The approved English phrases. Deliberately broad in one direction: a doubtful match blocks, it never permits. */
const STOP = /\b(unsubscribe|stop emailing me|remove me|(do not|don't) contact me)\b/i;

export const asksToStop = (subject: string, text: string): boolean =>
  STOP.test(`${subject}\n${newText(text)}`.normalize('NFKC').replace(/’/g, "'").replace(/\s+/g, ' '));

export function replyLabel(mail: { subject: string; text: string; autoSubmitted: boolean; bounce: object | null }): ReplyLabel {
  if (mail.bounce) return 'bounce';
  if (asksToStop(mail.subject, mail.text)) return 'unsubscribe';
  return mail.autoSubmitted ? 'out_of_office' : 'uncertain';
}

/** A model answer counts only when it says the input supports it. */
export function aiLabel(claim: { status: string; value: string | null }): ReplyLabel {
  return claim.status === 'supported' && (REPLY_LABELS as readonly string[]).includes(claim.value ?? '') ? (claim.value as ReplyLabel) : 'uncertain';
}
