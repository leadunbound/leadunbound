'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Form } from '@/components/ui/form';
import { NUMBER_SETTINGS, settingsFromForm, shortened, type Settings } from '@/lib/ai-settings';
import { api } from '@/lib/api';

export function Limits({ base, settings, onChange }: { base: string; settings: Settings; onChange: () => Promise<void> }) {
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState<ReturnType<typeof settingsFromForm>>();

  async function save(next: ReturnType<typeof settingsFromForm>) {
    await api('PUT', `${base}/ai/settings`, next);
    await onChange();
    setDeleting(undefined);
    setSaved(true);
  }
  return (
    <Card title="Limits and retention" description="For this workspace. A shorter retention period also removes what is already older.">
      <div onChange={() => setSaved(false)}>
        <Form
          submit="Save limits and retention"
          onSubmit={async (form) => {
            setSaved(false);
            const next = settingsFromForm(form);
            if (shortened(settings, next).length) setDeleting(next);
            else await save(next);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {NUMBER_SETTINGS.map(({ name, label, min, max }) => (
              <Field key={name} label={label} name={name} type="number" min={min} max={max} step={1} defaultValue={settings[name]} />
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="size-6" name="noHistory" defaultChecked={settings.noHistory} />
            Keep no history
          </label>
          <p className="text-sm text-muted">With no history, a task&apos;s input is removed when it finishes and its output can be read once.</p>
        </Form>
      </div>
      <Dialog open={deleting !== undefined} title="Delete older data?" onClose={() => setDeleting(undefined)}>
        <p className="text-sm">
          {`You are shortening: ${deleting ? shortened(settings, deleting).join(', ') : ''}. Data older than the new period is deleted and cannot be restored here.`}
        </p>
        <Form
          submit="Save and delete"
          variant="danger"
          secondary={<Button variant="secondary" onClick={() => setDeleting(undefined)}>Cancel</Button>}
          onSubmit={async ({ confirmation }) => {
            if (confirmation !== 'delete') throw new Error('Type delete to confirm');
            await save(deleting!);
          }}
        >
          <Field label='Type "delete" to confirm' name="confirmation" />
        </Form>
      </Dialog>
      <p role="status" className="text-sm">{saved ? 'Saved.' : ''}</p>
    </Card>
  );
}
