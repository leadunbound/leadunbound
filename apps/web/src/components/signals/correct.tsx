'use client';

import { useState } from 'react';
import { Choice, Field, Form } from '@/components/ui/form';
import { ApiError, api } from '@/lib/api';
import { SIGNAL_TYPES, correctionOf, words, type Signal } from '@/lib/signals';

/** An Owner's or Admin's correction of a signal. Title and event date stay: duplicates and retention rest on them. */
export function CorrectSignal({ base, signal, onCorrected }: { base: string; signal: Signal; onCorrected: () => Promise<void> }) {
  return (
    <details>
      <summary className="min-h-6 cursor-pointer font-medium">Correct signal</summary>
      <div className="mt-2">
        <Form
          submit="Save signal"
          onSubmit={async (data) => {
            await api('PATCH', `${base}/signals/${signal.id}`, correctionOf(data));
            await onCorrected();
          }}
        >
          <Choice label="Type" name="type" defaultValue={signal.type ?? ''}>
            <option value="">Unknown</option>
            {SIGNAL_TYPES.map((type) => (
              <option key={type} value={type}>
                {words(type)}
              </option>
            ))}
          </Choice>
          <Field label="Event country code" name="country" maxLength={2} pattern="[A-Za-z]{2}" required={false} defaultValue={signal.country ?? ''} />
          <Field label="Language code" name="language" maxLength={3} pattern="[A-Za-z]{2,3}" required={false} defaultValue={signal.language ?? ''} />
        </Form>
      </div>
    </details>
  );
}

/** As above, for a linked company. A similar name is for the person to decide, as on conversion. */
export function CorrectCompany({ base, company, onCorrected }: { base: string; company: Signal['companies'][number]; onCorrected: () => Promise<void> }) {
  const [similar, setSimilar] = useState(false);
  return (
    <details>
      <summary className="min-h-6 cursor-pointer font-medium break-words">Correct company {company.name}</summary>
      {/* Any further edit asks about duplicates again. */}
      <div className="mt-2" onChange={() => setSimilar(false)}>
        <Form
          submit={similar ? 'Save as a separate company' : 'Save company'}
          onSubmit={async (data) => {
            try {
              await api('PATCH', `${base}/companies/${company.id}`, { ...correctionOf(data), ...(similar ? { confirmNew: true } : {}) });
            } catch (e) {
              if (!(e instanceof ApiError)) throw e;
              if (e.code === 'domain_in_use') throw new Error('Another company has this website domain.', { cause: e });
              if (e.code !== 'possible_duplicate') throw e;
              setSimilar(true);
              throw new Error('Another company has this name. If they are different companies, save again.', { cause: e });
            }
            await onCorrected();
          }}
        >
          <Field label="Company name" name="name" maxLength={200} defaultValue={company.name} />
          <Field label="Website domain" name="domain" maxLength={253} required={false} defaultValue={company.domain ?? ''} />
          <Field label="Company country code" name="country" maxLength={2} pattern="[A-Za-z]{2}" required={false} defaultValue={company.country ?? ''} />
          <Field label="Company language code" name="language" maxLength={3} pattern="[A-Za-z]{2,3}" required={false} defaultValue={company.language ?? ''} />
        </Form>
      </div>
    </details>
  );
}
