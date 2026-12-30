'use client';

import Link from 'next/link';
import { useState, useCallback, useEffect } from 'react';
import { ActivationStatus } from '@/components/agents/checklist';
import { SequenceSteps, SequenceView } from '@/components/agents/sequence';
import { useDraft } from '@/components/ui/draft';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Choice, Field, Form, TextArea } from '@/components/ui/form';
import { ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { delaysFrom, waitsFrom } from '@/lib/sequence';
import type { Agent } from '@/lib/agents';

interface Draft {
  id: string; step: number; version: number; subject: string; body: string; decision: string;
  evidence: { value: string; evidenceIds: string[] }[];
}
interface Enrollment {
  id: string; address: string; contactId: string; eligibility: string; state: string; step: number;
  reason: string | null; dueAt: string | null; drafts: Draft[];
}
interface Campaign {
  id: string; agentId: string; state: string; goal: string; tone: string; language: string;
  budget: number; delays: number[]; enrollments: Enrollment[];
}
interface Data {
  items: Campaign[];
  contacts: { id: string; email: string }[];
  mailbox: { spf: boolean; dkim: boolean; dmarc: boolean; connected: boolean; dailyLimit: number } | null;
  sender: { name: string; company: string; address: string; email: string };
}
const link = 'link-text';
const describe = (err: unknown) => err instanceof Error ? err.message : 'Request failed';
const preview = (s: Data['sender']) => `DEMO · ${s.name} · ${s.company} · ${s.address} · Unsubscribe: [personal link]`;
const checks = (m: Data['mailbox']) => !m?.connected ? 'DEMO mailbox disconnected' :
  ['spf', 'dkim', 'dmarc'].map(k => k.toUpperCase() + ' ' + (m[k as 'spf' | 'dkim' | 'dmarc'] ? 'passed' : 'failed')).join(' · ');

function useCampaigns(id?: string) {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const result = await api<Data>('GET', base + '/campaigns' + (id ? '/' + encodeURIComponent(id) : ''));
    setData(result); setError('');
  }, [base, id]);
  useEffect(() => { void load().catch(e => setError(describe(e))); }, [load]);
  async function act(path: string, body: unknown = {}) {
    setBusy(true);
    try {
      if (path) await api('POST', base + path, body);
      await load();
    } catch (e) { setError(describe(e)); } finally { setBusy(false); }
  }
  return { data, error, base, load, act, busy, manager: workspace.role !== 'member' };
}
type Actions = ReturnType<typeof useCampaigns>;

export function Senders() {
  const { data, error, base, load } = useCampaigns();
  if (!data) return error ? <InlineError message={error} /> : <LoadingState label="Loading sender" />;
  return <><Card title="DEMO mailbox" description="Simulated SMTP and mailbox checks only. No external connection or real email.">
    <p>{data.sender.name} · {data.sender.email}</p>
    <p role="status">{checks(data.mailbox)}</p>
    <p className="text-sm text-muted">The test limit rises from one message on day one to two on day two and three thereafter. A lower cap always wins. A failed check pauses active campaigns.</p>
    <Form submit="Save and recheck" onSubmit={async d => {
      await api('POST', base + '/mailbox', { connected: d.connection === 'connect', fixture: d.fixture, dailyLimit: Number(d.limit) }); await load();
    }}>
      <Choice label="Mailbox connection" name="connection" defaultValue={data.mailbox?.connected ? 'connect' : 'disconnect'}>
        <option value="disconnect">Disconnect</option><option value="connect">Connect DEMO mailbox</option>
      </Choice>
      <Field name="limit" type="number" label="Mailbox daily cap" min={1} max={3} defaultValue={data.mailbox?.dailyLimit ?? 1} />
      <Choice label="Mock domain checks" name="fixture"><option value="pass">All aligned</option>{['spf', 'dkim', 'dmarc'].map(k => <option key={k} value={k}>{k.toUpperCase()} fails</option>)}</Choice>
    </Form>
  </Card>
  <SendingWindow base={base} /></>;
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
interface Window { configured: boolean; timezone: string | null; days: number[]; opens: string; closes: string }

/** G15: nothing is sent outside these hours, and nothing at all until a time zone is set. */
function SendingWindow({ base }: { base: string }) {
  const [current, setCurrent] = useState<Window>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const load = useCallback(async () => {
    try {
      setCurrent(await api<Window>('GET', base + '/sending-window'));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);
  if (error) return <ErrorState message={`Could not load the sending window: ${error}`} onRetry={() => void load()} />;
  if (!current) return <LoadingState label="Loading sending window" />;
  return <Card title="Sending window" description="Messages go out only on these days and hours, by the clock of the chosen time zone.">
    {!current.configured && <p className="text-sm">No time zone is set, so nothing can be sent.</p>}
    <Form submit="Save sending window" onSubmit={async d => {
      setSaved('');
      await api('PUT', base + '/sending-window', { timezone: d.timezone, days: DAYS.map((_, i) => i + 1).filter(day => d['day' + day]), opens: d.opens, closes: d.closes });
      await load();
      setSaved('Sending window saved');
    }}>
      <Field label="Time zone" name="timezone" list="time-zones" defaultValue={current.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} hint="For example Europe/Athens." />
      <datalist id="time-zones">{['UTC', ...Intl.supportedValuesOf('timeZone')].map(zone => <option key={zone} value={zone} />)}</datalist>
      <fieldset className="text-sm">
        <legend className="font-medium">Days</legend>
        <div className="mt-1 flex flex-wrap gap-x-4">
          {DAYS.map((name, i) => <label key={name} className="inline-flex min-h-9 items-center gap-2">
            <input type="checkbox" name={'day' + (i + 1)} defaultChecked={current.days.includes(i + 1)} />{name}
          </label>)}
        </div>
      </fieldset>
      <Field label="Opens at" name="opens" defaultValue={current.opens} pattern="([01]\d|2[0-3]):[0-5]\d" hint="24-hour time, for example 09:00." />
      <Field label="Closes at" name="closes" defaultValue={current.closes} pattern="(([01]\d|2[0-3]):[0-5]\d)|24:00" hint="24:00 is the end of the day." />
    </Form>
    <p role="status" className="text-sm">{saved}</p>
  </Card>;
}

function Editor({ agentId, c, a }: { agentId: string; c?: Campaign; a: Actions }) {
  const [task, setTask] = useState<{ taskId: string; contactId: string; step: number }>();
  const [notice, setNotice] = useState('');
  const form = useDraft(`sequence.${agentId}`, { goal: c?.goal ?? '', tone: c?.tone ?? '', language: c?.language ?? '', waits: waitsFrom(c?.delays), budget: String(c?.budget ?? 1) });
  const enter = (field: 'goal' | 'tone' | 'language' | 'budget') => (event: { target: { value: string } }) => form.set({ ...form.value, [field]: event.target.value });
  const data = a.data!;
  const path = '/campaigns/' + c?.id + '/drafts';
  if (!c || (!c.enrollments.length && a.manager && c.state === 'draft' && !notice)) return <Card title="Email sequence" description="One campaign per agent. Saving leaves the campaign inactive.">
    <Form submit={c ? 'Update sequence' : 'Save sequence'} onSubmit={async d => {
      await api(c ? 'PATCH' : 'POST', a.base + '/campaigns' + (c ? '/' + c.id : ''), { agentId, language: d.language, goal: d.goal, tone: d.tone, budget: Number(d.budget), delays: delaysFrom(form.value.waits) });
      form.clear();
      await a.load(); setNotice('Sequence saved');
    }}>
      <Field label="Goal" name="goal" value={form.value.goal} onChange={enter('goal')} maxLength={200} />
      <Field label="Tone" name="tone" value={form.value.tone} onChange={enter('tone')} maxLength={200} />
      <Choice name="language" label="Draft language" required value={form.value.language} onChange={enter('language')}><option value="">Choose language</option><option value="en">English</option></Choice>
      <SequenceSteps waits={form.value.waits} onChange={waits => form.set({ ...form.value, waits })} />
      <Field name="budget" label="Campaign daily cap" type="number" min={1} max={3} value={form.value.budget} onChange={enter('budget')} />
    </Form>
    {c && <Button variant="secondary" onClick={() => setNotice('Sequence saved')}>Prepare drafts</Button>}
  </Card>;
  if (!['draft', 'paused'].includes(c.state)) return null;
  return <Card title="Prepare a draft" description="Each recipient and step needs its own approval. Editing creates a pending version.">
    <p role="status">{notice}</p>
    {!data.contacts.length ? <p>No allow-listed DEMO contacts. Add buyer@example.test in Leads.</p> : <>
      <Form submit="Save pending draft" onSubmit={async d => {
        await api('POST', a.base + path, { contactId: d.contact, step: Number(d.step), subject: d.subject, body: d.body }); await a.load(); setNotice('Saved for review');
      }}>
        <Choice label="Test recipient" name="contact">{data.contacts.map(p => <option key={p.id} value={p.id}>{p.email}</option>)}</Choice>
        <Choice label="Sequence step" name="step">{c.delays.map((h, i) => <option key={i} value={i + 1}>{i + 1} · {h ? 'after ' + h + ' hours' : 'on activation'}</option>)}</Choice>
        <Field name="subject" label="Subject" maxLength={200} />
        <TextArea name="body" label="Message" rows={5} maxLength={5000} />
        <p className="text-sm text-muted">{preview(data.sender)}</p>
      </Form>
      {a.manager && <details><summary className="cursor-pointer">Prepare with AI</summary>
        <p className="text-sm">Uses the configured message provider. Redacted role, industry, qualification and company knowledge go to the provider. Check every claim. Unrecognized names may remain.</p>
        <Form submit="Request AI draft" onSubmit={async d => {
          const target = { contactId: d.contact!, step: Number(d.step) };
          const proposal = await api<{ taskId: string }>('POST', a.base + path, { ...target, generate: crypto.randomUUID() });
          setTask({ ...target, taskId: proposal.taskId });
        }}>
          <Choice label="AI recipient" name="contact">{data.contacts.map(p => <option key={p.id} value={p.id}>{p.email}</option>)}</Choice>
          <Choice label="AI step" name="step">{c.delays.map((_, i) => <option key={i}>{i + 1}</option>)}</Choice>
        </Form>
        {task && <Form submit="Load completed proposal for review" onSubmit={async () => { await api('POST', a.base + path, task); setTask(undefined); await a.load(); setNotice('AI proposal saved for review'); }}><p>Requested for step {task.step}. No approval is granted.</p></Form>}
      </details>}
    </>}
  </Card>;
}

function Messages({ c, a }: { c: Campaign; a: Actions }) {
  return <>{c.enrollments.map(e => <Card key={e.id} title={e.address} description={`${e.state} · Eligibility: ${e.eligibility}${e.reason ? ' · ' + e.reason : ''}`}>
    {e.state === 'scheduled' && e.dueAt && <p>Due {new Date(e.dueAt).toISOString()} UTC</p>}
    {e.drafts.map(d => <section aria-label={`Step ${d.step} version ${d.version}`} key={d.id} className="space-y-2 border-t border-line pt-3 break-words">
      <h3 className="font-semibold">Step {d.step} · Version {d.version} · {d.decision}</h3>
      <p>{d.subject}</p><p className="whitespace-pre-wrap">{d.body}</p>
      <p className="text-sm text-muted">{preview(a.data!.sender)}</p>
      {d.evidence.length ? <ul>{d.evidence.map((claim, i) => <li key={i}>{claim.value} · {claim.evidenceIds.join(', ')}</li>)}</ul> : <p className="text-sm">Manual draft · Check all claims before approval.</p>}
      {['paused', 'draft'].includes(c.state) && d.step >= e.step && <>
        <details><summary className="cursor-pointer">Edit message</summary>
          <Form submit="Save new version" onSubmit={async v => { await api('POST', a.base + '/campaigns/' + c.id + '/drafts', { contactId: e.contactId, step: d.step, subject: v.subject, body: v.body }); await a.load(); }}>
            <Field label="Edit subject" name="subject" defaultValue={d.subject} /><TextArea label="Edit body" name="body" defaultValue={d.body} />
          </Form>
        </details>
        {a.manager && d.decision === 'pending' && <div className="flex flex-wrap gap-2">
          <Button disabled={a.busy || e.eligibility !== 'eligible'} onClick={() => void a.act('/drafts/' + d.id + '/approve')}>Approve version</Button>
          <Button variant="secondary" disabled={a.busy} onClick={() => void a.act('/drafts/' + d.id + '/reject')}>Reject version</Button>
        </div>}
      </>}
      {a.manager && e.state === 'delivery_unknown' && e.step === d.step && <Button disabled={a.busy} onClick={() => void a.act('/enrollments/' + e.id + '/reconcile', { messageId: d.id })}>Reconcile with mock mailbox</Button>}
    </section>)}
  </Card>)}</>;
}

export function Outreach({ agent, checklist = false, id, review = false, from = '' }: { agent?: Agent; checklist?: boolean; id?: string; review?: boolean; /** Kept on links back into the wizard. */ from?: string }) {
  const a = useCampaigns(id);
  if (!a.data) return a.error ? <InlineError message={a.error} /> : <LoadingState label="Loading campaigns" />;
  const data = a.data;
  const c = agent ? data.items.find(x => x.agentId === agent.id) : id ? data.items[0] : undefined;
  const visible = data.items.filter(x => !review || x.enrollments.some(e => e.drafts.some(d => d.decision === 'pending')));
  if (!agent && !id) return review && !visible.length ? null : <Card title={review ? 'Draft review' : 'Campaigns'}>
    {!visible.length && <p>No campaigns yet. Start from an agent.</p>}
    {visible.map(x => <div key={x.id} className="space-y-3"><Link className={link} href={'/campaigns/' + x.id}>{x.goal} · {x.state}</Link>{review && <Messages c={x} a={a} />}</div>)}
    <InlineError message={a.error} />
  </Card>;
  return <div className="space-y-4 break-words">
    <InlineError message={a.error} />
    {c && <Card title={c.goal} description={`DEMO · ${c.state} · English · ${c.tone} · ${c.budget} per day`}>
      <SequenceView delays={c.delays} />
      <p>Every version needs approval. A block, withdrawal, opt-out or failed sender check stops delivery. No real emails.</p>
      <Button variant="secondary" disabled={a.busy} onClick={() => void a.act('')}>Refresh campaign</Button>
    </Card>}
    {!checklist && <Editor agentId={agent?.id ?? c!.agentId} c={c} a={a} />}
    {c && <Messages c={c} a={a} />}
    {(checklist || id) && <Card title="Activation checklist">
      <ActivationStatus base={a.base} campaign={c} mailbox={data.mailbox} agent={agent} wizard={step => `/agents/new?agent=${agent?.id ?? c!.agentId}&step=${step}${from}`} />
      {a.manager && c && <div className="flex flex-wrap gap-2">
        {(['activate', 'resume', 'pause', 'cancel'] as const).filter(k => ({ activate: ['draft'], resume: ['paused'], pause: ['active'], cancel: ['active', 'paused'] })[k].includes(c.state)).map(k =>
          <Button key={k} variant={k === 'cancel' ? 'danger' : 'secondary'} disabled={a.busy} onClick={() => void a.act('/campaigns/' + c.id + '/' + k)}>{k[0]!.toUpperCase() + k.slice(1)} campaign</Button>)}
      </div>}
      {agent && <Link className={link} href={'/agents/' + agent.id + '/overview'}>Keep sourcing only</Link>}
    </Card>}
    {!checklist && agent && <Link className={link} href={'/agents/new?agent=' + agent.id + '&step=5' + from}>Continue to checklist</Link>}
  </div>;
}
