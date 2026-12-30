'use client';

import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { MAX_VALUE_LENGTH, MAX_VALUES, SIZE_PRESETS, addTags, countryName, countryOf, searchCountries } from '@/lib/pickers';

const input = 'mt-1 block min-h-10 w-full rounded-control border border-control bg-surface px-3 py-1.5 text-base text-fg';

interface Picker {
  label: string;
  /** The form reads one value per line under this name. */
  name: string;
  value: string[];
  onChange: (value: string[]) => void;
  /** Typed and not yet added. It is saved with the rest, so nothing typed is lost. */
  pending: string;
  onPending: (text: string) => void;
}

function Chips({ values, show, onRemove }: { values: string[]; show: (value: string) => string; onRemove: (value: string) => void }) {
  if (!values.length) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5">
      {values.map((value) => (
        <li key={value} className="flex max-w-full items-center gap-1 rounded-full border border-line bg-accent-soft py-0.5 pr-1 pl-3">
          <span className="min-w-0 break-words">{show(value)}</span>
          <button type="button" aria-label={`Remove ${show(value)}`} onClick={() => onRemove(value)} className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-line">
            <span aria-hidden="true">✕</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Free values as removable tags. Enter or "Add" makes one; commas are part of the value. */
export function TagPicker({ label, name, value, onChange, pending, onPending, hint, all = value }: Picker & { hint: string; /** Submitted instead of `value` where the tags show only part of the field. */ all?: string[] }) {
  const id = useId();
  const full = value.length >= MAX_VALUES;
  const add = () => {
    onChange(addTags(value, pending));
    onPending('');
  };
  return (
    <div className="text-sm">
      <label id={`${id}-label`} htmlFor={id} className="font-medium">
        {label}
      </label>
      <Chips values={value} show={(tag) => tag} onRemove={(tag) => onChange(value.filter((held) => held !== tag))} />
      <div className="flex items-end gap-2">
        <input
          id={id}
          className={input}
          value={pending}
          maxLength={MAX_VALUE_LENGTH}
          aria-describedby={`${id}-hint`}
          onChange={(event) => onPending(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // Enter adds the value; it does not save the whole form.
            event.preventDefault();
            add();
          }}
        />
        <Button variant="secondary" aria-describedby={`${id}-label`} disabled={!pending.trim() || full} onClick={add}>
          Add
        </Button>
      </div>
      <p id={`${id}-hint`} className="mt-1 text-muted">
        {full ? `The limit is ${MAX_VALUES} values.` : hint}
      </p>
      <input type="hidden" name={name} value={addTags(all, pending).join('\n')} />
    </div>
  );
}

/** Countries by name. The stored value is the two-letter code. */
export function CountryPicker({ label, name, value, onChange, pending, onPending }: Picker) {
  const id = useId();
  const found = searchCountries(pending, value);
  const typed = countryOf(pending);
  const suggestions = useRef<HTMLDivElement>(null);
  // They open under the box, which may sit just above a wizard's buttons.
  useEffect(() => {
    if (pending.trim() && document.activeElement?.id === id) suggestions.current?.scrollIntoView({ block: 'nearest' });
  }, [pending, id]);
  const choose = (code: string) => {
    if (!value.includes(code)) onChange([...value, code]);
    onPending('');
    document.getElementById(id)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const code = typed ?? found[0];
    if (code) choose(code);
  };
  // The browser then keeps the form from being saved while the box holds something that is no country.
  const check = (element: HTMLInputElement | null) => element?.setCustomValidity(pending.trim() && !typed ? 'Choose a country from the list, or clear the box.' : '');
  return (
    <div className="text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Chips values={value} show={countryName} onRemove={(code) => onChange(value.filter((held) => held !== code))} />
      <input id={id} ref={check} className={input} value={pending} autoComplete="off" aria-describedby={`${id}-hint`} onChange={(event) => onPending(event.target.value)} onKeyDown={onKeyDown} />
      <p id={`${id}-hint`} className="mt-1 text-muted">
        Type a name or two-letter code, such as Germany or DE.
      </p>
      <p role="status" className="sr-only">
        {pending.trim() ? `${found.length} countries match.` : ''}
      </p>
      {pending.trim() && (
        <div ref={suggestions} className="mt-1 flex flex-wrap gap-1.5">
          {found.map((code) => (
            <Button key={code} variant="secondary" onClick={() => choose(code)}>
              {countryName(code)} ({code})
            </Button>
          ))}
          {found.length === 0 && !typed && <span className="text-muted">No country matches.</span>}
        </div>
      )}
      <input type="hidden" name={name} value={[...value, ...(typed && !value.includes(typed) ? [typed] : [])].join('\n')} />
    </div>
  );
}

/** Common headcount ranges as boxes; any other wording as a tag. */
export function SizePicker({ label, value, onChange, ...rest }: Picker) {
  const presets: readonly string[] = SIZE_PRESETS;
  return (
    <div className="space-y-2 text-sm">
      <fieldset>
        <legend className="font-medium">{label}: common ranges</legend>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {SIZE_PRESETS.map((size) => (
            <label key={size} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-control border border-control bg-surface px-3 has-checked:border-accent has-checked:bg-accent-soft">
              <input type="checkbox" checked={value.includes(size)} onChange={(event) => onChange(event.target.checked ? [...value, size] : value.filter((held) => held !== size))} />
              {size}
            </label>
          ))}
        </div>
      </fieldset>
      <TagPicker
        label={`${label}: own range`}
        {...rest}
        all={value}
        value={value.filter((size) => !presets.includes(size))}
        onChange={(custom) => onChange([...value.filter((size) => presets.includes(size)), ...custom])}
        hint="Such as 50-200, 500+ or <10. Other wording matches only identical text."
      />
    </div>
  );
}
