import Link from 'next/link';
import type { ReactNode } from 'react';
import { ThemeChooser } from './theme';
import { Brand } from './ui/brand';

export const PUBLIC_PAGES = [['/docs', 'Documentation'], ['/self-host', 'Self-host'], ['/privacy', 'Privacy']] as const;
const link = 'inline-flex min-h-9 items-center font-medium text-accent underline';

export function PublicLinks() {
  return (
    <nav aria-label="About this software" className="flex flex-wrap justify-center gap-x-4 text-sm">
      {PUBLIC_PAGES.map(([href, label]) => <Link key={href} className={link} href={href}>{label}</Link>)}
    </nav>
  );
}

/** A page anyone may read: it asks the API nothing. */
export function PublicLayout({ title, hero = false, children }: { title: string; hero?: boolean; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl space-y-5 p-4 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p><Brand /></p>
        <Link className={link} href="/login">Sign in</Link>
      </header>
      <h1 className={hero ? 'pt-4 text-4xl font-semibold tracking-tight sm:text-5xl' : 'text-2xl font-semibold tracking-tight sm:text-3xl'}>{title}</h1>
      <div className="space-y-4 break-words [&_h2]:text-lg [&_h2]:font-semibold [&_ul>li]:ml-5 [&_ul>li]:list-disc [&_ul]:space-y-1">{children}</div>
      <footer className="space-y-3 border-t border-line pt-4">
        <PublicLinks />
        <div className="flex justify-center"><ThemeChooser /></div>
      </footer>
    </main>
  );
}
