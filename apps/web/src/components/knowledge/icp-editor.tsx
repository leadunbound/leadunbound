'use client';

import { useState } from 'react';
import { CountryPicker, SizePicker, TagPicker } from '@/components/knowledge/pickers';
import { Button } from '@/components/ui/button';
import { useDraft } from '@/components/ui/draft';
import { Field, Form } from '@/components/ui/form';
import { FIELD_LABELS, ICP_FIELDS, criteriaFromForm, type IcpCriteria, type IcpField } from '@/lib/knowledge';

const EXAMPLES: Partial<Record<IcpField, string>> = {
  titles: 'Such as Head of Procurement. Press Enter after each.',
  industries: 'Such as Water utilities. Press Enter after each.',
  companyTypes: 'Such as Municipal company. Press Enter after each.',
};

interface Draft {
  name: string;
  /** Keyed by form name: `titles`, …, `exclude.titles`, …. */
  values: Record<string, string[]>;
  pending: Record<string, string>;
}

/** What was typed stays in the form when saving fails. */
export function IcpEditor({
  label,
  name,
  criteria,
  draft,
  onSave,
  onCancel,
}: {
  label: string;
  name: string;
  criteria: IcpCriteria;
  /** Set for a new ICP: what was entered then survives leaving the screen. */
  draft?: string;
  onSave: (name: string, criteria: IcpCriteria) => Promise<void>;
  onCancel: () => void;
}) {
  const initial: Draft = {
    name,
    values: Object.fromEntries(ICP_FIELDS.flatMap((field) => [[field, criteria[field]], [`exclude.${field}`, criteria.exclusions[field]]])),
    pending: {},
  };
  const [own, setOwn] = useState(initial);
  const kept = useDraft(draft ?? 'unused', initial);
  const state = draft ? kept.value : own;
  const update = draft ? kept.set : setOwn;
  const excluded = ICP_FIELDS.reduce((sum, field) => sum + (state.values[`exclude.${field}`]?.length ?? 0), 0);
  // Open when there is something to see; afterwards the person decides.
  const [openExclusions] = useState(excluded > 0 || ICP_FIELDS.some((field) => state.pending[`exclude.${field}`]));

  const picker = (field: IcpField, key: string, text: string) => {
    const shared = {
      label: text,
      name: key,
      value: state.values[key] ?? [],
      onChange: (value: string[]) => update((held) => ({ ...held, values: { ...held.values, [key]: value } })),
      pending: state.pending[key] ?? '',
      onPending: (pending: string) => update((held) => ({ ...held, pending: { ...held.pending, [key]: pending } })),
    };
    if (field === 'countries') return <CountryPicker key={key} {...shared} />;
    if (field === 'companySizes') return <SizePicker key={key} {...shared} />;
    return <TagPicker key={key} {...shared} hint={EXAMPLES[field]!} />;
  };

  return (
    <div role="group" aria-label={label}>
      <Form
        submit="Save ICP"
        onSubmit={async (data) => {
          await onSave(data.name ?? '', criteriaFromForm(data));
          kept.clear();
        }}
        secondary={
          <Button
            variant="ghost"
            onClick={() => {
              kept.clear();
              onCancel();
            }}
          >
            Cancel
          </Button>
        }
      >
        <Field label="Name" name="name" value={state.name} onChange={(event) => update({ ...state, name: event.target.value })} maxLength={100} placeholder="Such as Utilities in the DACH region" />
        <p className="text-sm text-muted">Leave a field empty if it does not matter.</p>
        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold">Wanted</legend>
          {ICP_FIELDS.map((field) => picker(field, field, FIELD_LABELS[field]))}
        </fieldset>
        <details className="rounded-control border border-line p-3" open={openExclusions}>
          <summary className="text-sm font-semibold">Exclusions (optional{excluded ? `, ${excluded} set` : ''})</summary>
          <fieldset className="mt-3 space-y-4">
            <legend className="text-sm text-muted">Anyone matching one of these is left out.</legend>
            {ICP_FIELDS.map((field) => picker(field, `exclude.${field}`, `Excluded ${FIELD_LABELS[field].toLowerCase()}`))}
          </fieldset>
        </details>
      </Form>
    </div>
  );
}
