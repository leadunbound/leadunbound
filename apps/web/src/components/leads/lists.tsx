'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { LeadTabs } from '@/components/leads/tabs';
import { useSession } from '@/components/shell/session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Form } from '@/components/ui/form';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { personName, type Contact } from '@/lib/leads';

interface List {
  id: string;
  name: string;
  members: number;
}

export function Lists() {
  const { workspace } = useSession();
  const base = `/api/v1/workspaces/${workspace.id}`;
  const [lists, setLists] = useState<List[]>();
  const [open, setOpen] = useState<{ id: string; contacts: Contact[]; more: boolean }>();
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    try {
      setLists((await api<{ items: List[] }>('GET', `${base}/lists`)).items);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }, [base]);
  useEffect(() => void load(), [load]);

  async function run(action: () => Promise<unknown>) {
    setActionError('');
    try {
      await action();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed');
    }
  }
  const show = async (id: string) => {
    const page = await api<{ items: Contact[]; nextCursor: string | null }>('GET', `${base}/contacts?limit=200&listId=${id}`);
    setOpen({ id, contacts: page.items, more: !!page.nextCursor });
  };

  return (
    <>
      <LeadTabs current="lists" />
      {error && <ErrorState message={`Could not load the lists: ${error}`} onRetry={() => void load()} />}
      <InlineError message={actionError} />
      <Card title="Create list">
        <Form
          submit="Create list"
          onSubmit={async (data) => {
            await api('POST', `${base}/lists`, { name: data.name });
            await load();
          }}
        >
          <Field label="Name" name="name" maxLength={100} />
        </Form>
      </Card>
      {!lists ? (
        !error && <LoadingState label="Loading lists" />
      ) : lists.length === 0 ? (
        <EmptyState title="No lists yet">Create one, then add contacts to it from the contacts page.</EmptyState>
      ) : (
        lists.map((list) => (
          <Card key={list.id} title={list.name} description={`${list.members} ${list.members === 1 ? 'contact' : 'contacts'}`}>
            {open?.id !== list.id ? (
              <Button variant="secondary" onClick={() => void run(() => show(list.id))}>
                Show contacts
              </Button>
            ) : open.contacts.length === 0 ? (
              <p className="text-sm">
                This list is empty. Add contacts from{' '}
                <Link href="/leads" className="underline">
                  the contacts page
                </Link>
                .
              </p>
            ) : (
              <>
                <ul aria-label={`Contacts in ${list.name}`} className="space-y-1 text-sm">
                  {open.contacts.map((contact) => (
                    <li key={contact.id} className="flex flex-wrap items-center justify-between gap-2 break-words">
                      <Link href={`/leads/${contact.id}`} className="underline">
                        {personName(contact)}
                      </Link>
                      <Button
                        variant="secondary"
                        aria-label={`Remove ${personName(contact)} from ${list.name}`}
                        onClick={() =>
                          void run(async () => {
                            await api('DELETE', `${base}/lists/${list.id}/members/${contact.id}`);
                            await Promise.all([show(list.id), load()]);
                          })
                        }
                      >
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
                {open.more && <p className="text-sm text-muted">The first 200 are shown.</p>}
              </>
            )}
          </Card>
        ))
      )}
    </>
  );
}
