'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { when } from '@/components/agents/status';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field, Form, TextArea } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { StatusPill } from '@/components/ui/status';
import { api } from '@/lib/api';

const LABELS: Record<string, string> = {
  interested: 'Interested', not_interested: 'Not interested', unsubscribe: 'Unsubscribe', neutral: 'Neutral',
  out_of_office: 'Out of office', bounce: 'Bounce', uncertain: 'Uncertain',
};
const SOURCES: Record<string, string> = { rule: 'set by a rule', ai: 'suggested by AI', person: 'set by a person' };
const SENT: Record<string, string> = { queued: 'Queued', sent: 'Sent', delivery_unknown: 'Delivery unknown, never resent', blocked: 'Not sent' };
const link = 'link-text break-all';
const describe = (err: unknown) => (err instanceof Error ? err.message : 'Request failed');

interface Summary { id: string; address: string; label: string; labelSource: string; held: boolean; verified: boolean; lastMessageAt: string; goal: string }
interface Detail extends Summary {
  manage: boolean;
  messages: { id: string; direction: 'in' | 'out'; subject: string; body: string; at: string; sendState: string | null; reason: string | null }[];
}

function useRead<T>(path: string) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<T>('GET', base + path));
      setError('');
    } catch (e) {
      // What could not be re-read may no longer be this person's to see.
      setData(undefined);
      setError(describe(e));
    }
  }, [base, path, workspace.role]);
  useEffect(() => void load(), [load]);
  return { data, error, load, base };
}

const Held = () => <StatusPill tone="warning" label="Waiting for a decision" />;

export function Inbox() {
  const { data, error, load } = useRead<{ items: Summary[] }>('/inbox');
  if (error) return <ErrorState message={`Could not load the inbox: ${error}`} onRetry={() => void load()} />;
  if (!data) return <LoadingState label="Loading inbox" />;
  return <Card title="Replies" description="Test mailbox only. Every reply stops the remaining steps.">
    <Button variant="secondary" onClick={() => void load()}>Check again</Button>
    {!data.items.length ? <EmptyState title="No replies yet">Replies appear here after an approved message is answered.</EmptyState> : (
      <ul aria-label="Conversations" className="divide-y divide-line">
        {data.items.map((c) => (
          <li key={c.id} className="py-2 text-sm break-words">
            <Link className={link} href={'/inbox/' + c.id}>{c.address}</Link>
            <p className="flex flex-wrap items-center gap-2">
              <span>{LABELS[c.label] ?? c.label}</span>
              {c.held && <Held />}
              <span className="text-muted">{c.goal} · <time dateTime={c.lastMessageAt}>{when(c.lastMessageAt)}</time></span>
            </p>
          </li>
        ))}
      </ul>
    )}
  </Card>;
}

export function Conversation({ id }: { id: string }) {
  const path = '/conversations/' + encodeURIComponent(id);
  const { data, error, load, base } = useRead<Detail>(path);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<{ kind: 'classify' | 'draft-reply'; taskId: string }>();
  const [reply, setReply] = useState({ subject: '', body: '' });
  const [queued, setQueued] = useState(0);
  if (error) return <ErrorState message={`Could not load the conversation: ${error}`} onRetry={() => void load()} />;
  if (!data) return <LoadingState label="Loading conversation" />;

  async function act(action: () => Promise<unknown>, done = '') {
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      await action();
      setNotice(done);
    } catch (e) {
      setFailure(describe(e));
    }
    await load();
    setBusy(false);
  }
  const latest = data.messages.filter((m) => m.direction === 'in').at(-1);
  const subject = reply.subject || (latest ? (/^re:/i.test(latest.subject) ? latest.subject : `Re: ${latest.subject}`).slice(0, 200) : '');
  const ask = (kind: 'classify' | 'draft-reply') => act(async () => {
    const { taskId } = await api<{ taskId: string }>('POST', `${base}${path}/${kind}`, { generate: crypto.randomUUID() });
    setTask({ kind, taskId });
  }, 'Requested. Load the answer when it is ready.');
  const take = () => act(async () => {
    const answer = await api<{ subject?: string; body?: string }>('POST', `${base}${path}/${task!.kind}`, { taskId: task!.taskId });
    if (task!.kind === 'draft-reply') setReply({ subject: answer.subject!, body: answer.body! });
    setTask(undefined);
  }, task?.kind === 'draft-reply' ? 'Proposal placed in the reply. Check every word before sending.' : 'Label updated');

  return <div className="space-y-4 break-words">
    <Link className={link} href="/inbox">All replies</Link>
    <InlineError message={failure} />
    <p role="status" className="text-sm">{notice}</p>
    <Card title={data.address} description={data.goal}>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span>Label: {LABELS[data.label] ?? data.label}, {SOURCES[data.labelSource] ?? data.labelSource}</span>
        {data.held && <Held />}
      </p>
      {data.manage && <Choice label="Correct the label" value={data.label} disabled={busy} hint="A label changes no block and sends nothing."
        onChange={(e) => void act(() => api('PATCH', base + path, { label: e.target.value }), 'Label updated')}>
        {Object.entries(LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Choice>}
      {data.held && <div className="space-y-2">
        <p className="text-sm">No campaign writes to this address until an Owner or Admin decides.</p>
        {!data.verified && <p className="text-sm">The sender of this message could not be verified, so nothing was blocked. If it asks to stop, block the address.</p>}
        {data.manage && <div className="flex flex-wrap gap-2">
          <Button disabled={busy} variant="secondary" onClick={() => void act(() => api('POST', `${base}${path}/resolve`, { action: 'release' }), 'Released')}>Allow contact again</Button>
          <Button disabled={busy} variant="danger" onClick={() => void act(() => api('POST', `${base}${path}/resolve`, { action: 'suppress' }), 'Address blocked')}>Block this address</Button>
        </div>}
      </div>}
    </Card>
    <Card title="Messages">
      <Button variant="secondary" disabled={busy} onClick={() => void load()}>Check again</Button>
      <ol aria-label="Messages" className="space-y-3">
        {data.messages.map((m) => (
          <li key={m.id} className={`space-y-1 rounded-control border border-line p-3 text-sm ${m.direction === 'in' ? 'bg-canvas' : 'sm:ml-8'}`}>
            <p className="text-muted">
              {m.direction === 'in' ? 'Received' : (SENT[m.sendState ?? ''] ?? 'Reply')}{m.reason ? ` · ${m.reason}` : ''} · <time dateTime={m.at}>{when(m.at)}</time>
            </p>
            <p className="font-medium">{m.subject}</p>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        ))}
      </ol>
    </Card>
    {data.manage && <Card title="Write a reply" description="Sent through the test mailbox after the same opt-out, permission and limit checks as any message. A DEMO signature and unsubscribe link are added.">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => void ask('draft-reply')}>Propose a reply with AI</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void ask('classify')}>Suggest a label with AI</Button>
        {task && <Button disabled={busy} onClick={() => void take()}>Load the answer</Button>}
      </div>
      <p className="text-sm text-muted">AI sends the reply text, without the names on record, to the configured provider. Other names in it may remain.</p>
      {/* A queued reply empties the form, so that a second press cannot send it again. */}
      <Form key={`${queued}:${reply.body}`} submit="Send reply" onSubmit={async (values) => {
        await api('POST', `${base}${path}/send`, { subject: values.subject, body: values.body });
        setReply({ subject: '', body: '' });
        setQueued((n) => n + 1);
        setNotice('Reply queued');
        await load();
      }}>
        <Field label="Subject" name="subject" defaultValue={subject} maxLength={200} />
        <TextArea label="Reply" name="body" rows={6} maxLength={5000} defaultValue={reply.body} />
      </Form>
    </Card>}
  </div>;
}
