/** What the server checks before a campaign may be activated, one item each. The server decides; this only reports. */
export interface CampaignFacts {
  campaign:
    | {
        delays: number[];
        enrollments: Array<{ address: string; step: number; state: string; eligibility: string; drafts: Array<{ step: number; version: number; decision: string }> }>;
      }
    | undefined;
  mailbox: { spf: boolean; dkim: boolean; dmarc: boolean; connected: boolean } | null;
  /** `null` when it could not be read. */
  windowSet: boolean | null;
  /** Addresses whose reply is held for a person; `complete` is false when the inbox holds more than was read. */
  replies: { held: string[]; complete: boolean } | null;
}

export interface CheckItem {
  key: 'sequence' | 'recipients' | 'approvals' | 'eligibility' | 'replies' | 'sender' | 'window';
  label: string;
  done: boolean;
  /** Not done because it could not be established, not because it is known to be missing. */
  unknown?: true;
  detail: string;
  /** `sequence` is the agent's communication step; the rest are addresses. */
  resolve: { to: string; label: string } | null;
}

/** An enrollment in one of these states is not written to again. */
const FINISHED = ['completed', 'cancelled', 'unsubscribed', 'replied', 'bounced'];

/** Only these kinds are fetched; a manual list or webhook is never "fetched", blocked or not. */
export const fetchableSources = <S extends { kind: string; blockedReason: string | null }>(sources: S[]): S[] =>
  sources.filter((source) => (source.kind === 'rss' || source.kind === 'ted') && !source.blockedReason);

/** The server refuses to approve, activate or resume for an address with a held reply. */
function replyItem(replies: CampaignFacts['replies'], enrollments: Array<{ address: string; state: string }>): CheckItem {
  const held = new Set(replies?.held);
  const all = enrollments.filter((enrollment) => held.has(enrollment.address));
  const waiting = all.filter((enrollment) => !FINISHED.includes(enrollment.state)).map((enrollment) => enrollment.address);
  const stopped = all.filter((enrollment) => FINISHED.includes(enrollment.state)).map((enrollment) => enrollment.address);
  const open = (addresses: string[]) => `A reply from ${addresses.join(', ')} is waiting for a decision.`;
  const item = (done: boolean, detail: string, unknown = false): CheckItem => ({
    key: 'replies',
    label: 'Replies waiting for a decision',
    done,
    ...(unknown ? { unknown: true as const } : {}),
    detail: stopped.length ? `${detail} ${open(stopped)} The sequence already stopped for that address.` : detail,
    resolve: all.length ? { to: '/inbox', label: 'Open the inbox' } : null,
  });
  if (!replies) return item(false, 'Replies could not be read. Activation checks them again.', true);
  if (waiting.length) return item(false, `${open(waiting)} Until it is decided, nothing can be approved or activated for that address.`);
  if (enrollments.every((enrollment) => FINISHED.includes(enrollment.state))) return item(false, 'Checked once there are recipients.', true);
  if (!replies.complete) return item(false, 'Only the newest conversations could be read. Activation checks all of them.', true);
  return item(true, 'None from the recipients still to be written to.');
}

export function activationChecklist({ campaign, mailbox, windowSet, replies }: CampaignFacts): CheckItem[] {
  const recipients = (campaign?.enrollments ?? []).filter((enrollment) => !FINISHED.includes(enrollment.state));
  let needed = 0;
  let approved = 0;
  for (const enrollment of recipients) {
    for (let step = enrollment.step; step <= campaign!.delays.length; step++) {
      needed++;
      const newest = enrollment.drafts.filter((draft) => draft.step === step).sort((a, b) => b.version - a.version)[0];
      if (newest?.decision === 'approved') approved++;
    }
  }
  const eligible = recipients.filter((enrollment) => enrollment.eligibility === 'eligible').length;
  const reasons = [...new Set(recipients.filter((enrollment) => enrollment.eligibility !== 'eligible').map((enrollment) => enrollment.eligibility))];
  const failed = mailbox?.connected ? (['spf', 'dkim', 'dmarc'] as const).filter((check) => !mailbox[check]) : [];

  const item = (key: CheckItem['key'], label: string, done: boolean, detail: string, to: string, action: string): CheckItem => ({
    key,
    label,
    done,
    detail,
    resolve: done ? null : { to, label: action },
  });
  return [
    item('sequence', 'Email sequence', campaign !== undefined, campaign ? `Saved: ${campaign.delays.length === 1 ? 'one message' : `${campaign.delays.length} messages`}.` : 'Not saved yet.', 'sequence', 'Set up the sequence'),
    item('recipients', 'Recipients', recipients.length > 0, recipients.length ? `${recipients.length} still to be written to.` : campaign?.enrollments.length ? 'None left to write to.' : 'None yet. Add an approved lead with a draft.', 'sequence', 'Prepare a draft'),
    item('approvals', 'Message approvals', needed > 0 && approved === needed, needed ? `${approved} of ${needed} remaining messages approved.` : 'Nothing to approve yet. Every message needs an owner or admin.', '/review', 'Open the review queue'),
    item('eligibility', 'Recipient permission', recipients.length > 0 && eligible === recipients.length, recipients.length ? [`${eligible} of ${recipients.length} recipients eligible.`, ...reasons.map((reason) => `${reason.replaceAll('_', ' ')}.`)].join(' ') : 'Each recipient needs a recorded email permission and a reviewed policy.', '/leads', 'Open leads'),
    replyItem(replies, campaign?.enrollments ?? []),
    item('sender', 'Test sender', Boolean(mailbox?.connected) && failed.length === 0, !mailbox?.connected ? 'The DEMO mailbox is disconnected.' : failed.length ? `Failed: ${failed.map((check) => check.toUpperCase()).join(', ')}.` : 'DEMO mailbox connected. SPF, DKIM and DMARC passed.', '/settings/senders', 'Open sender settings'),
    item('window', 'Sending window', windowSet === true, windowSet === null ? 'Could not be read.' : windowSet ? 'Days, hours and time zone are set.' : 'No time zone is set, so nothing can be sent.', '/settings/senders', 'Set the sending window'),
  ];
}
