'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Choice, Field } from '@/components/ui/form';
import type { IcpChoice } from '@/lib/knowledge';
import { NO_FILTERS, OUTCOME_LABELS, SIGNAL_TYPES, isFiltered, words, type Filters } from '@/lib/signals';

function Pick({ label, value, onChange, children }: { label: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <Choice label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {children}
    </Choice>
  );
}

const MORE = ['icpMatch', 'sourceId', 'country', 'language', 'from', 'to'] as const;

/** Choices apply at once; typed text applies with "Apply filters". */
export function Filtering({
  filters,
  sources,
  icps,
  onChange,
  onClear,
}: {
  filters: Filters;
  sources: Array<{ id: string; name: string }>;
  icps: IcpChoice[];
  onChange: (filters: Filters) => void;
  onClear: () => void;
}) {
  const [typed, setTyped] = useState(filters);
  useEffect(() => setTyped(filters), [filters]);
  const set = (name: keyof Filters) => (value: string) => onChange({ ...typed, [name]: value });
  const type = (name: keyof Filters) => ({
    value: typed[name],
    required: false,
    onChange: (event: { target: { value: string } }) => setTyped({ ...typed, [name]: event.target.value }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    onChange(typed);
  }

  return (
    <form onSubmit={submit} aria-label="Filter and sort" className="space-y-3 rounded-card border border-line bg-surface p-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Pick label="Sort by" value={typed.sort} onChange={set('sort')}>
          <option value="priority">Priority</option>
          <option value="recency">Newest</option>
        </Pick>
        <Pick label="Match against" value={typed.icpId} onChange={set('icpId')}>
          <option value="">All ICPs</option>
          {icps.map((icp) => (
            <option key={icp.id} value={icp.id}>
              {icp.name}
            </option>
          ))}
        </Pick>
        <Pick label="Type" value={typed.type} onChange={set('type')}>
          <option value="">Any</option>
          {SIGNAL_TYPES.map((value) => (
            <option key={value} value={value}>
              {words(value)}
            </option>
          ))}
          <option value="unknown">Unknown</option>
        </Pick>
        <Pick label="State" value={typed.state} onChange={set('state')}>
          <option value="">Open</option>
          <option value="new">New</option>
          <option value="saved">Saved</option>
          <option value="converted">Converted</option>
          <option value="dismissed">Dismissed</option>
        </Pick>
        <Field label="Search text" maxLength={100} {...type('q')} />
      </div>
      {/* Open already when one of these narrows the list, so that no filter works unseen. */}
      <details open={MORE.some((name) => filters[name] !== '') || undefined}>
        <summary className="text-sm font-medium">More filters</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Pick label="ICP result" value={typed.icpMatch} onChange={set('icpMatch')}>
            <option value="">Any</option>
            {Object.entries(OUTCOME_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Pick>
          <Pick label="Source" value={typed.sourceId} onChange={set('sourceId')}>
            <option value="">Any</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </Pick>
          <Field label="Event country code" maxLength={7} pattern="[A-Za-z]{2}|[Uu][Nn][Kk][Nn][Oo][Ww][Nn]" title="Two letters, or unknown" {...type('country')} />
          <Field label="Language code" maxLength={7} pattern="[A-Za-z]{2,3}|[Uu][Nn][Kk][Nn][Oo][Ww][Nn]" title="Two or three letters, or unknown" {...type('language')} />
          <Field label="From date" type="date" {...type('from')} />
          <Field label="To date" type="date" {...type('to')} />
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Apply filters</Button>
        {isFiltered({ ...NO_FILTERS, ...filters }) && (
          <Button variant="secondary" onClick={onClear}>
            Clear all
          </Button>
        )}
      </div>
    </form>
  );
}
