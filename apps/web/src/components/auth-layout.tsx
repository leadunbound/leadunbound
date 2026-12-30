import type { ReactNode } from 'react';
import { PublicLinks } from './public-layout';
import { Brand } from './ui/brand';
import { ThemeChooser } from './theme';
import { TAGLINE } from '@/lib/brand';

export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-4">
      <div className="space-y-2 text-center">
        <p>
          <Brand />
        </p>
        <p className="font-semibold">{TAGLINE}</p>
        <p className="text-sm text-muted">Find business customers and contact them, with a person approving every message.</p>
      </div>
      <div className="space-y-4 rounded-card border border-line bg-surface p-5 shadow-card sm:p-6">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {children}
      </div>
      <PublicLinks />
      <div className="flex justify-center">
        <ThemeChooser />
      </div>
    </main>
  );
}
