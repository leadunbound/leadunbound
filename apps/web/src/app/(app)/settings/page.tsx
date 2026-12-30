'use client';

import { Account } from '@/components/settings/account';
import { DemoJobCard } from '@/components/settings/demo-job';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Form, Select } from '@/components/ui/form';
import { Cell, Row, Table } from '@/components/ui/table';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';

type Role = 'owner' | 'admin' | 'member';
interface Member { userId: string; name: string; email?: string; role: Role }
interface Invitation { id: string; email: string; role: Role; expiresAt: string }
interface Offer { id: string; userId: string; name: string; offeredBy: string; expiresAt: string }
interface Deletion { purgeAfter: string; approvalRequired: boolean; approved: boolean; requestedByMe: boolean }
type Departure = 'leave' | 'admin' | 'member';

export default function Settings() {
  const { me, workspace, reload } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const manage = workspace.role !== 'member';
  const owner = workspace.role === 'owner';
  const grantable: Role[] = owner ? ['member', 'admin', 'owner'] : ['member'];
  const stepDowns: Departure[] = owner ? ['admin', 'member'] : manage ? ['member'] : [];
  const [members, setMembers] = useState<Member[]>();
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [link, setLink] = useState('');
  const [removing, setRemoving] = useState<Member>();
  const [deleting, setDeleting] = useState(false);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [offering, setOffering] = useState<Member>();
  const [departing, setDeparting] = useState<Departure>();
  const [inviteRole, setInviteRole] = useState<Role>('member');

  const load = useCallback(async () => {
    try {
      setMembers((await api<{ items: Member[] }>('GET', `${base}/members`)).items);
      if (manage) setInvitations((await api<{ items: Invitation[] }>('GET', `${base}/invitations`)).items);
      setOffers((await api<{ items: Offer[] }>('GET', `${base}/ownership-offers`)).items);
      setDeletion((await api<{ deletion: Deletion | null }>('GET', base)).deletion);
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Request failed');
      // What could not be re-read may no longer hold, for example after a role change (R-14).
      setOffers([]);
      setInvitations([]);
    }
  }, [base, manage]);
  useEffect(() => void load(), [load, workspace.role]);

  async function act(action: () => Promise<unknown>) {
    setActionError('');
    try {
      await action();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
    await load();
    await reload();
  }

  async function actOnSelf(action: () => Promise<unknown>) {
    setActionError('');
    try {
      await action();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
    await reload();
  }

  return (
    <>
      <InlineError message={actionError} />
      {offers.length > 0 && (
        <Card title="Pending ownership offers">
          <ul className="space-y-3">
            {offers.map((offer) => (
              <li key={offer.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 break-words">
                  {offer.userId === me.user.id
                    ? `${offer.offeredBy} offers you ownership of ${workspace.name}.`
                    : `${offer.offeredBy} offered ownership to ${offer.name}.`}{' '}
                  Expires {new Date(offer.expiresAt).toLocaleDateString()}.
                </span>
                {offer.userId === me.user.id ? (
                  <>
                    <Button onClick={() => void actOnSelf(() => api('POST', `${base}/ownership-offers/${offer.id}/accept`, {}))}>Accept ownership</Button>
                    <Button variant="secondary" onClick={() => void act(() => api('DELETE', `${base}/ownership-offers/${offer.id}`))}>Decline</Button>
                  </>
                ) : (
                  <Button variant="secondary" aria-label={`Withdraw offer to ${offer.name}`}
                    onClick={() => void act(() => api('DELETE', `${base}/ownership-offers/${offer.id}`))}>Withdraw</Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Members">
        {loadError ? (
          <ErrorState message={`Could not load members: ${loadError}`} onRetry={() => void load()} />
        ) : !members ? (
          <LoadingState label="Loading members" />
        ) : (
          <Table caption="Workspace members" columns={manage ? ['Name', 'Email', 'Role', 'Actions'] : ['Name', 'Role']}>
            {members.map((m) => {
              const self = m.userId === me.user.id;
              const removable = !self && m.role !== 'owner' && (owner || (manage && m.role === 'member'));
              return (
                <Row key={m.userId}>
                  <Cell label="Name">{m.name}{self ? ' (you)' : ''}</Cell>
                  {manage && <Cell label="Email">{m.email}</Cell>}
                  <Cell label="Role">
                    {owner && removable ? (
                      <Select aria-label={`Role of ${m.name}`} options={['member', 'admin']} value={m.role}
                        onChange={(e) => void act(() => api('PATCH', `${base}/members/${m.userId}`, { role: e.target.value }))} />
                    ) : m.role}
                  </Cell>
                  {manage && (
                    <Cell label="Actions">
                      {removable ? (
                        <span className="flex flex-wrap gap-2">
                          {owner && (
                            <Button variant="secondary" aria-label={`Offer ownership to ${m.name}`} onClick={() => setOffering(m)}>Offer ownership</Button>
                          )}
                          <Button variant="secondary" aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>Remove</Button>
                        </span>
                      ) : <span className="text-muted">None</span>}
                    </Cell>
                  )}
                </Row>
              );
            })}
          </Table>
        )}
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-2">
      <Account />

      <Card
        title="Your membership"
        description={owner ? 'Only you can end your own ownership. A workspace always keeps at least one owner.' : undefined}
      >
        <p className="text-sm">Your role is {workspace.role}.</p>
        <div className="flex flex-wrap gap-2">
          {stepDowns.map((role) => (
            <Button key={role} variant="secondary" onClick={() => setDeparting(role)}>Step down to {role}…</Button>
          ))}
          <Button variant="secondary" onClick={() => setDeparting('leave')}>Leave workspace…</Button>
        </div>
      </Card>
      </div>

      {manage && (
        <Card title="Invite someone" description="No email is sent. Copy the link and pass it on privately. It works once and expires in 7 days.">
          <Form submit="Create invitation" onSubmit={async (data) => {
            const created = await api<{ token: string }>('POST', `${base}/invitations`, data);
            setLink(`${window.location.origin}/invite#${created.token}`);
            setInviteRole('member');
            await load();
          }}>
            <Field label="Email" name="email" type="email" />
            <label className="block text-sm font-medium">
              Role
              <Select name="role" options={grantable} value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as Role)} className="mt-1 block font-normal" />
            </label>
            {inviteRole === 'owner' && (
              <Field label="Your password" hint="Needed to grant ownership." name="password" type="password" autoComplete="current-password" />
            )}
          </Form>
          <div role="status">
            {link && (
              <p className="rounded-control border border-line p-2 text-sm break-all">
                <span className="block text-muted">Invitation link, shown once</span>
                <span data-testid="invite-link">{link}</span>
              </p>
            )}
          </div>
          {loadError ? null : invitations.length === 0 ? (
            <EmptyState title="No pending invitations" />
          ) : (
            <Table caption="Pending invitations" columns={['Email', 'Role', 'Expires', 'Actions']}>
              {invitations.map((i) => (
                <Row key={i.id}>
                  <Cell label="Email">{i.email}</Cell>
                  <Cell label="Role">{i.role}</Cell>
                  <Cell label="Expires">{new Date(i.expiresAt).toLocaleDateString()}</Cell>
                  <Cell label="Actions">
                    <Button variant="secondary" aria-label={`Revoke invitation for ${i.email}`}
                      onClick={() => void act(() => api('DELETE', `${base}/invitations/${i.id}`))}>Revoke</Button>
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Card>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
      {manage && (
        <Card title="Rename workspace">
          <Form submit="Save name" onSubmit={async (data) => { await api('PATCH', base, data); await reload(); }}>
            <Field label="Workspace name" name="name" defaultValue={workspace.name} />
          </Form>
        </Card>
      )}
      {owner && (
        <Card title="Create another workspace">
          <Form submit="Create workspace" onSubmit={async (data) => { await api('POST', '/api/v1/workspaces', data); await reload(); }}>
            <Field label="New workspace name" name="name" />
          </Form>
        </Card>
      )}
      </div>
      {owner && !deletion && (
        <Card title="Delete workspace" description="Deletes the workspace and its records after seven days. It is read only until then, and with a second owner it also needs their approval.">
          <Button variant="danger" onClick={() => setDeleting(true)}>Delete workspace…</Button>
        </Card>
      )}
      {owner && deletion && (
        <Card title="Deletion pending" description="Any owner can cancel until the workspace is deleted. Campaigns and agents that were stopped stay paused.">
          <p className="text-sm">
            {workspace.name} will be deleted on {new Date(deletion.purgeAfter).toLocaleString()}.{' '}
            {!deletion.approvalRequired ? '' : deletion.approved
              ? 'A second owner has approved.'
              : 'It needs the approval of another owner before then, or the request lapses.'}
          </p>
          {deletion.approvalRequired && !deletion.approved && !deletion.requestedByMe && (
            <Form submit="Approve deletion" variant="danger"
              onSubmit={async (data) => { await api('POST', `${base}/deletion/approve`, data); await load(); }}>
              <Field label="Your password" hint="Needed to approve." name="password" type="password" autoComplete="current-password" />
            </Form>
          )}
          <Button variant="secondary" onClick={() => void act(() => api('POST', `${base}/deletion/cancel`, {}))}>Cancel deletion</Button>
        </Card>
      )}

      {/* Diagnostics, open to every role as before. */}
      <DemoJobCard workspaceId={workspace.id} />

      <Dialog open={removing !== undefined} title="Remove member?" onClose={() => setRemoving(undefined)}>
        <p className="text-sm break-words">{removing?.name} ({removing?.email}) will immediately lose access to {workspace.name}.</p>
        <div className="flex flex-wrap gap-2">
          {/* Cancel comes first so that it receives focus. */}
          <Button variant="secondary" onClick={() => setRemoving(undefined)}>Cancel</Button>
          <Button variant="danger" onClick={() => {
            const target = removing!;
            setRemoving(undefined);
            void act(() => api('DELETE', `${base}/members/${target.userId}`));
          }}>Remove member</Button>
        </div>
      </Dialog>

      <Dialog open={offering !== undefined} title="Offer ownership?" onClose={() => setOffering(undefined)}>
        <p className="text-sm break-words">
          If {offering?.name} ({offering?.email}) accepts within 7 days they become an owner of {workspace.name}. You will not be able to remove or demote them.
        </p>
        <Form submit="Send offer"
          secondary={<Button variant="secondary" onClick={() => setOffering(undefined)}>Cancel</Button>}
          onSubmit={async (data) => {
            await api('POST', `${base}/ownership-offers`, { userId: offering!.userId, password: data.password });
            setOffering(undefined);
            await load();
          }}>
          <Field label="Your password" name="password" type="password" autoComplete="current-password" />
        </Form>
      </Dialog>

      <Dialog open={departing !== undefined} title={departing === 'leave' ? 'Leave workspace?' : 'Step down?'} onClose={() => setDeparting(undefined)}>
        <p className="text-sm break-words">
          {departing === 'leave'
            ? `You will immediately lose access to ${workspace.name}. Someone has to invite you again for you to return.`
            : `Your role in ${workspace.name} becomes ${departing}. You cannot raise it again yourself.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setDeparting(undefined)}>Cancel</Button>
          <Button variant="danger" onClick={() => {
            const choice = departing!;
            setDeparting(undefined);
            void actOnSelf(() => choice === 'leave'
              ? api('DELETE', `${base}/membership`)
              : api('PATCH', `${base}/members/${me.user.id}`, { role: choice }));
          }}>{departing === 'leave' ? 'Leave workspace' : 'Step down'}</Button>
        </div>
      </Dialog>

      <Dialog open={deleting} title="Delete workspace?" onClose={() => setDeleting(false)}>
        <p className="text-sm">{workspace.name} becomes read only now, and is deleted with its records in seven days unless an owner cancels.</p>
        <Form submit="Schedule deletion" variant="danger"
          secondary={<Button variant="secondary" onClick={() => setDeleting(false)}>Cancel</Button>}
          onSubmit={async (data) => { await api('DELETE', base, data); setDeleting(false); await load(); await reload(); }}>
          <Field label={`Type "${workspace.name}" to confirm`} name="confirmName" />
          <Field label="Your password" name="password" type="password" autoComplete="current-password" />
        </Form>
      </Dialog>
    </>
  );
}
