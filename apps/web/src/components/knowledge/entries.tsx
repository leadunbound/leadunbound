'use client';

import { useState } from 'react';
import { useKnowledge } from '@/components/knowledge/profile';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { useDraft } from '@/components/ui/draft';
import { Choice, Form, TextArea } from '@/components/ui/form';
import { EmptyState } from '@/components/ui/states';
import { KIND_LABELS, KNOWLEDGE_KINDS, sourceText, type Entry } from '@/lib/knowledge';

/** `adding` hides the form, not what was typed into it. */
export function Entries({ adding = true }: { adding?: boolean }) {
  const { profile, change } = useKnowledge();
  const [editing, setEditing] = useState('');
  const [removing, setRemoving] = useState<Entry>();
  const draft = useDraft('entry', { kind: KNOWLEDGE_KINDS[0] as string, content: '' });

  return (
    <Card title="Company, offer and context" description="What the platform knows about your company, with where each statement came from.">
      {profile.entries.length === 0 && <EmptyState title="Nothing saved yet">Analyse your website or add an entry by hand.</EmptyState>}
      <ul className="space-y-3">
        {profile.entries.map((entry) => (
          <li key={entry.id} className="space-y-2 rounded-control border border-line p-3 text-sm">
            <p className="font-medium">{KIND_LABELS[entry.kind]}</p>
            {editing === entry.id ? (
              <Form
                submit="Save entry"
                onSubmit={async ({ content }) => {
                  await change({ update: [{ id: entry.id, content }] });
                  setEditing('');
                }}
                secondary={
                  <Button variant="ghost" onClick={() => setEditing('')}>
                    Cancel
                  </Button>
                }
              >
                <TextArea label={`${KIND_LABELS[entry.kind]} text`} name="content" defaultValue={entry.content} maxLength={2000} required />
              </Form>
            ) : (
              <p className="whitespace-pre-wrap break-words">{entry.content}</p>
            )}
            <p className="break-words text-muted">
              {sourceText(entry)} on {new Date(entry.sourceDate).toLocaleDateString()}
              {entry.sourceUrl && `: ${entry.sourceUrl}`}
            </p>
            {editing !== entry.id && (
              <div className="flex gap-2">
                <Button variant="secondary" aria-label={`Edit ${KIND_LABELS[entry.kind]}: ${entry.content.slice(0, 40)}`} onClick={() => setEditing(entry.id)}>
                  Edit
                </Button>
                <Button variant="danger" aria-label={`Delete ${KIND_LABELS[entry.kind]}: ${entry.content.slice(0, 40)}`} onClick={() => setRemoving(entry)}>
                  Delete
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <div hidden={!adding}>
        <Form
          submit="Add entry"
          onSubmit={async ({ kind, content }) => {
            await change({ add: [{ kind, content }] });
            draft.reset({ kind: draft.value.kind, content: '' });
          }}
        >
          <Choice label="Kind of entry" name="kind" value={draft.value.kind} onChange={(event) => draft.set({ ...draft.value, kind: event.target.value })}>
            {KNOWLEDGE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABELS[kind]}
              </option>
            ))}
          </Choice>
          <TextArea label="New entry text" name="content" maxLength={2000} required value={draft.value.content} onChange={(event) => draft.set({ ...draft.value, content: event.target.value })} />
        </Form>
      </div>

      <Dialog open={removing !== undefined} title="Delete entry?" onClose={() => setRemoving(undefined)}>
        <p className="text-sm break-words">{removing?.content}</p>
        <Form
          submit="Delete entry"
          variant="danger"
          onSubmit={async () => {
            await change({ remove: [removing!.id] });
            setRemoving(undefined);
          }}
          secondary={
            <Button variant="secondary" autoFocus onClick={() => setRemoving(undefined)}>
              Cancel
            </Button>
          }
        >
          <p className="text-sm">The entry is removed and no longer used.</p>
        </Form>
      </Dialog>
    </Card>
  );
}
