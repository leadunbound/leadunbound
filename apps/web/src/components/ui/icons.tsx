import type { SVGProps } from 'react';

// Original line icons on a 20px grid.
const paths = {
  overview: 'M3 3h6v6H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 11h6v6H3z',
  agents: 'M10 3v3M5 7h10v9H5zM8 11h.01M12 11h.01M8 14h4M3 10v4M17 10v4',
  discover: 'M9 3a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM13.5 13.5 17 17',
  leads: 'M7 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 17c0-3 2-5 5-5s5 2 5 5M13 5h5M13 9h5M14 13h4',
  review: 'M4 3h12v14H4zM7 10l2 2 4-4',
  inbox: 'M3 4h14v12H3zM3 11h4l1 2h4l1-2h4',
  reports: 'M4 17V9M10 17V4M16 17v-6',
  knowledge: 'M4 4h5a2 2 0 0 1 1 2v11a2 2 0 0 0-1-1H4zM16 4h-5a2 2 0 0 0-1 2v11a2 2 0 0 1 1-1h5z',
  settings: 'M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4',
  menu: 'M3 5h14M3 10h14M3 15h14',
  collapse: 'M12 5l-5 5 5 5',
  expand: 'M8 5l5 5-5 5',
  close: 'M5 5l10 10M15 5 5 15',
  check: 'M4 10l4 4 8-9',
  clock: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6v4l3 2',
  alert: 'M10 3 2 17h16zM10 8v4M10 14.5h.01',
  info: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 9v5M10 6.5h.01',
  plus: 'M10 4v12M4 10h12',
  upload: 'M10 13V4M6 8l4-4 4 4M4 16h12',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
      <path d={paths[name]} />
    </svg>
  );
}
