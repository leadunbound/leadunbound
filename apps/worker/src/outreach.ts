import { createHash, randomBytes } from 'node:crypto';
import { withContext, type PrismaClient, type Tx } from '@osp/database';
import { decideEligibility, demoFooter, demoRecipient, DEMO_SENDER, draftProblem, mockLimit, type EligibilityFacts } from '@osp/shared';
import type { DemoMailbox } from './mail.js';

/** A send holds the workspace lock while the mailbox answers, which is bounded by the transport's timeouts. */
const SEND_TRANSACTION_MS = 30_000;

type Claim = EligibilityFacts & {
  retry: boolean; draft: string; email: string; address: string; subject: string; body: string;
  active: boolean; approved: boolean; reviewed: boolean; retained: boolean; sender: boolean; duplicate: boolean;
  limit: number; days: number; budget: number; used: number; campaignUsed: number;
  policy: (NonNullable<EligibilityFacts['policy']> & { version: number }) | null;
};

/** `inboxRead` is false when the mailbox could not be read just before: a reply might be waiting there. */
export async function deliverDemo(db: PrismaClient, workspaceId: string, jobId: string, mailbox: DemoMailbox, inboxRead: boolean) {
  await withContext(db, { workspaceId }, async tx => {
    const [row] = await tx.$queryRaw<{ claim: Claim | null }[]>`SELECT outreach_claim(${jobId}::uuid) AS claim`;
    const c = row?.claim;
    if (c) {
      const permission = c.permission;
      if (permission?.expiresAt) permission.expiresAt = new Date(permission.expiresAt);
      const decision = decideEligibility({ ...c, hasAddress: !!c.email }, new Date());
      const [held] = await tx.$queryRaw<{ held: boolean }[]>`SELECT outreach_held(${jobId}::uuid) AS held`;
      const open = await windowOpen(tx);
      const denial = !inboxRead ? 'inbox_unavailable' : held?.held ? 'reply_hold' : !c.active || !c.approved || !c.reviewed ? 'approval' :
        !c.sender ? 'sender' : !c.retained ? 'expired' :
          !demoRecipient(c.email) || c.address !== c.email ? 'recipient' :
            decision.result !== 'eligible' ? decision.reasons[0] :
              c.duplicate ? 'previous_contact' :
                c.used >= mockLimit(c.days, c.limit) || c.campaignUsed >= c.budget ? 'budget' :
                  // Last, so that a message the window holds back is one that could otherwise go.
                  draftProblem(c.subject + ' ' + c.body) ?? (open ? null : 'sending_window');
      let outcome = 'blocked';
      let proof = 'unknown';
      let hash: string | null = null;
      // The initial job claim committed before this transaction. A lost worker
      // might already have submitted its message, even if the transaction rolled back.
      if (c.retry) outcome = 'delivery_unknown';
      else if (!denial && decision.result === 'eligible') {
        const { message, token } = compose(c.draft, c.email, c.subject, c.body);
        hash = token();
        // An ambiguous return must commit as unknown, never throw to the retrying queue.
        outcome = 'delivery_unknown';
        try {
          const response = await mailbox(message);
          if (response === 'accepted') outcome = 'sent';
          if (response === 'timeout_found') proof = 'found';
          if (response === 'timeout_absent') proof = 'not_accepted';
          if (response === 'rejected') { outcome = 'blocked'; hash = null; }
        } catch { /* No automatic retry of an uncertain delivery. */ }
      }
      const reasons = c.retry ? ['interrupted'] : denial ? [denial] : outcome === 'blocked' ? ['mailbox_rejected'] : decision.reasons;
      await tx.$queryRaw`SELECT outreach_finish(${jobId}::uuid,${c.draft}::uuid,${outcome},${proof},${hash},${decision.result},${reasons}::text[],${c.policy?.version ?? null}::int)::text`;
    }
    await tx.job.updateMany({ where: { id: jobId, status: 'running' }, data: { status: 'succeeded' } });
  }, SEND_TRANSACTION_MS);
}

type Reply = EligibilityFacts & {
  retry: boolean; message: string; email: string; address: string; subject: string; body: string; thread: string[];
  approved: boolean; sender: boolean; retained: boolean; bounced: boolean; limit: number; days: number; used: number;
  policy: (NonNullable<EligibilityFacts['policy']> & { version: number }) | null;
};

/** A reply a person wrote and sent. The same opt-out, permission and budget rules as a campaign message. */
export async function deliverReply(db: PrismaClient, workspaceId: string, jobId: string, mailbox: DemoMailbox, inboxRead: boolean) {
  await withContext(db, { workspaceId }, async tx => {
    const [row] = await tx.$queryRaw<{ claim: Reply | null }[]>`SELECT reply_claim(${jobId}::uuid) AS claim`;
    const c = row?.claim;
    if (c) {
      const permission = c.permission;
      if (permission?.expiresAt) permission.expiresAt = new Date(permission.expiresAt);
      const decision = decideEligibility({ ...c, hasAddress: !!c.email }, new Date());
      const open = await windowOpen(tx);
      const denial = !inboxRead ? 'inbox_unavailable' : !c.approved ? 'approval' : !c.sender ? 'sender' : !c.retained ? 'expired' :
        !demoRecipient(c.email) || c.address !== c.email || c.bounced ? 'recipient' :
          decision.result !== 'eligible' ? decision.reasons[0] : c.used >= mockLimit(c.days, c.limit) ? 'budget' : !open ? 'sending_window' : null;
      let outcome = 'blocked';
      let proof = 'unknown';
      let hash: string | null = null;
      if (c.retry) outcome = 'delivery_unknown';
      else if (!denial) {
        const { message, token } = compose(c.message, c.email, c.subject, c.body);
        const last = c.thread.at(-1);
        if (last) Object.assign(message.headers, { 'In-Reply-To': last, References: c.thread.slice(-10).join(' ') });
        hash = token();
        outcome = 'delivery_unknown';
        try {
          const response = await mailbox(message);
          if (response === 'accepted') outcome = 'sent';
          if (response === 'timeout_found') proof = 'found';
          if (response === 'timeout_absent') proof = 'not_accepted';
          if (response === 'rejected') { outcome = 'blocked'; hash = null; }
        } catch { /* Never retried. */ }
      }
      const reasons = c.retry ? ['interrupted'] : denial ? [denial] : outcome === 'blocked' ? ['mailbox_rejected'] : decision.reasons;
      await tx.$queryRaw`SELECT reply_finish(${jobId}::uuid,${outcome},${proof},${hash},${decision.result},${reasons}::text[],${c.policy?.version ?? null}::int)::text`;
    }
    await tx.job.updateMany({ where: { id: jobId, status: 'running' }, data: { status: 'succeeded' } });
  }, SEND_TRANSACTION_MS);
}

/** G15, asked in the sending transaction, immediately before the message goes. */
async function windowOpen(tx: Tx): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ open: boolean }[]>`SELECT send_window_open() AS open`;
  return row?.open === true;
}

/** Every message carries the sender's identity and a one-click way out. */
function compose(id: string, to: string, subject: string, body: string) {
  const secret = randomBytes(32).toString('base64url');
  const link = `https://demo.example.test/api/v1/unsubscribe/${secret}`;
  return {
    link,
    token: () => createHash('sha256').update(secret).digest('hex'),
    message: {
      from: `${DEMO_SENDER.name} <${DEMO_SENDER.email}>`, to, subject,
      body: body + '\n\n' + demoFooter(link), idempotencyKey: id,
      headers: { 'Message-ID': `<${id}@example.test>`, 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } as Record<string, string>,
    },
  };
}
