'use client';

import { useId } from 'react';
import type { CardChoice } from '@/lib/choices';

/** One choice from a few, each explained. Radio buttons underneath, so arrow keys move between them. */
export function ChoiceCards({ legend, name, choices, value, onChange }: { legend: string; name: string; choices: readonly CardChoice[]; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <fieldset className="text-sm">
      <legend className="font-medium">{legend}</legend>
      <div className="mt-1 grid gap-2 sm:grid-cols-2">
        {choices.map((choice) => (
          <label
            key={choice.value}
            className="flex cursor-pointer items-start gap-2 rounded-control border border-control bg-surface p-3 has-checked:border-accent has-checked:bg-accent-soft"
          >
            <input type="radio" className="mt-0.5 size-5 shrink-0" name={name} value={choice.value} checked={value === choice.value} onChange={() => onChange(choice.value)} aria-labelledby={`${id}-${choice.value}`} aria-describedby={`${id}-${choice.value}-about`} />
            <span className="min-w-0">
              <span id={`${id}-${choice.value}`} className="block font-semibold">
                {choice.title}
              </span>
              <span id={`${id}-${choice.value}-about`} className="block space-y-1">
                <span className="block">{choice.purpose}</span>
                <span className="block text-muted">{choice.needs}</span>
                <span className="block font-medium">{choice.availability}</span>
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
