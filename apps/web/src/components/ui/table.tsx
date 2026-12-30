import type { ReactNode } from 'react';

/**
 * Rows stack into labelled blocks on phones and tablets, so no action is hidden
 * off-screen. Roles are explicit because changing display can drop them.
 */
export function Table({ caption, columns, children }: { caption: string; columns: string[]; children: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-control border border-line lg:overflow-x-auto">
      <table role="table" className="w-full text-left text-sm max-lg:block">
        <caption className="sr-only">{caption}</caption>
        <thead role="rowgroup" className="border-b border-line bg-canvas text-xs text-muted max-lg:sr-only">
          <tr role="row">
            {columns.map((column) => (
              <th key={column} role="columnheader" scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="divide-y divide-line max-lg:block">
          {children}
        </tbody>
      </table>
    </div>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return (
    <tr role="row" className="hover:bg-accent-soft max-lg:block max-lg:py-2">
      {children}
    </tr>
  );
}

export function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell" className="px-3 py-2 align-middle max-lg:flex max-lg:items-center max-lg:justify-between max-lg:gap-3 max-lg:py-1">
      <span aria-hidden="true" className="text-muted lg:hidden">
        {label}
      </span>
      <span className="max-lg:min-w-0 max-lg:text-right max-lg:[overflow-wrap:anywhere]">{children}</span>
    </td>
  );
}
