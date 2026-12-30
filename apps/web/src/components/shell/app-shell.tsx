'use client';

import Link from 'next/link';
import { draftSession } from '@/components/ui/draft';
import { SESSION_KEY, endDrafts, purgeDrafts, removeDrafts } from '@/lib/drafts';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, api, type Me } from '@/lib/api';
import { ThemeChooser } from '@/components/theme';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Icon } from '@/components/ui/icons';
import { EmptyState, ErrorState, InlineError, LoadingState } from '@/components/ui/states';
import { SettingsTabs } from '@/components/settings/owner-only';
import { NAVIGATION, pageInfo } from './nav';
import { SessionContext } from './session';
import { Brand, BrandMark } from '@/components/ui/brand';
import { PRODUCT_NAME } from '@/lib/brand';

const stored = (key: string) => {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const store = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preference lasts for this page only.
  }
};

function Navigation({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="space-y-4">
      {NAVIGATION.map(({ group, modules }) => (
        <div key={group}>
          <p className={collapsed ? 'sr-only' : 'px-2 pb-1 text-xs font-semibold tracking-wider text-muted uppercase'}>{group}</p>
          <ul className="space-y-1">
            {modules.map((module) => {
              const layout = `flex min-h-10 items-center gap-2.5 rounded-control px-2 text-sm ${collapsed ? 'justify-center' : ''}`;
              const active = module.href !== undefined && (pathname === module.href || pathname.startsWith(`${module.href}/`));
              return (
                <li key={module.label}>
                  {module.href ? (
                    <Link
                      href={module.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? module.label : undefined}
                      className={`${layout} ${active ? 'bg-accent-soft font-semibold text-accent' : 'hover:bg-canvas'}`}
                    >
                      <Icon name={module.icon} />
                      <span className={collapsed ? 'sr-only' : ''}>{module.label}</span>
                    </Link>
                  ) : (
                    <span className={`${layout} text-muted`} title={`${module.label}: not available yet`}>
                      <Icon name={module.icon} />
                      <span className={collapsed ? 'sr-only' : 'flex-1'}>{module.label}</span>
                      <span className={collapsed ? 'sr-only' : 'rounded border border-dashed border-control px-1 text-xs'}>Not available</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function UserMenu({ me, onSignOut }: { me: Me; onSignOut: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={`User menu for ${me.user.email}`}
        onClick={() => setOpen(!open)}
        className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-control bg-accent-soft text-sm font-semibold text-accent uppercase"
      >
        {me.user.name.slice(0, 1)}
      </button>
      {open && (
        <div className="absolute right-0 z-10 mt-2 w-64 space-y-3 rounded-card border border-line bg-surface p-3 shadow-lg">
          <div className="text-sm">
            <p className="font-medium break-words">{me.user.name}</p>
            <p className="break-all text-muted">{me.user.email}</p>
          </div>
          <ThemeChooser />
          <InlineError message={error} />
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => void onSignOut().catch(() => setError('Sign-out failed. You are still signed in.'))}
          >
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}

/** Signed-in frame. Redirects to sign-in when there is no session. */
export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me>();
  const [selected, setSelected] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      setMe(await api<Me>('GET', '/api/v1/me'));
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace('/login');
      else setError('Could not load your account.');
    }
  }, [router]);

  useEffect(() => {
    void reload();
    setSelected(stored('workspace'));
    setCollapsed(stored('sidebar') === 'collapsed');
  }, [reload, pathname]);

  useEffect(() => {
    // The drawer belongs to narrow screens only.
    const wide = window.matchMedia('(min-width: 768px)');
    const close = () => wide.matches && setDrawer(false);
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, []);

  const [signOutError, setSignOutError] = useState('');

  // Unsaved form text of someone else, or from before a sign-out, does not stay in the tab.
  const userId = me?.user.id;
  useEffect(() => {
    if (!userId) return;
    try {
      purgeDrafts(window.sessionStorage, draftSession(), userId);
    } catch {
      // Without storage nothing was kept.
    }
    const elsewhere = (event: StorageEvent) => {
      if (event.key !== SESSION_KEY) return;
      removeDrafts(window.sessionStorage);
      void reload();
    };
    window.addEventListener('storage', elsewhere);
    return () => window.removeEventListener('storage', elsewhere);
  }, [userId, reload]);

  if (!me) {
    return (
      <main className="mx-auto max-w-md p-8">
        {error ? <ErrorState message={error} onRetry={() => void reload()} /> : <LoadingState label="Loading your account" />}
      </main>
    );
  }
  const workspace = me.workspaces.find((w) => w.id === selected) ?? me.workspaces[0];
  const { title, description } = pageInfo(pathname);

  async function signOut() {
    setSignOutError('');
    try {
      await api('POST', '/api/auth/sign-out', {});
    } catch (failure) {
      setSignOutError(failure instanceof Error ? failure.message : 'Sign-out failed');
      return;
    }
    try {
      endDrafts(window.localStorage, window.sessionStorage);
    } catch {
      // Without storage nothing was kept.
    }
    router.replace('/login');
  }

  return (
    <div className="flex min-h-screen">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-20 focus:rounded-control focus:bg-surface focus:p-2">
        Skip to content
      </a>
      <aside className={`hidden shrink-0 border-r border-line bg-surface md:block ${collapsed ? 'w-16' : 'w-60'}`}>
        <div className="sticky top-0 flex h-screen flex-col overflow-y-auto p-2">
          <p className="flex px-1 pt-2 pb-5">
            {collapsed ? <BrandMark alone /> : <Brand />}
          </p>
          <Navigation collapsed={collapsed} />
          <Button
            variant="ghost"
            className="mt-auto"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => {
              store('sidebar', collapsed ? 'expanded' : 'collapsed');
              setCollapsed(!collapsed);
            }}
          >
            <Icon name={collapsed ? 'expand' : 'collapse'} />
            {!collapsed && 'Collapse'}
          </Button>
        </div>
      </aside>

      <Dialog open={drawer} placement="left" title={PRODUCT_NAME} onClose={() => setDrawer(false)}>
        <Navigation collapsed={false} onNavigate={() => setDrawer(false)} />
        <Button variant="secondary" onClick={() => setDrawer(false)}>
          Close menu
        </Button>
      </Dialog>

      <div className="min-w-0 flex-1">
        {signOutError && <p role="alert" className="border-b border-line bg-surface px-3 py-2">{signOutError}</p>}
        <header className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
          <Button variant="ghost" className="md:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}>
            <Icon name="menu" />
          </Button>
          {workspace && (
            <label className="flex min-w-0 items-center gap-2 text-sm">
              <span className="sr-only sm:not-sr-only sm:text-muted">Workspace</span>
              <select
                className="min-h-9 max-w-full min-w-0 rounded-control border border-control bg-surface px-2"
                value={workspace.id}
                onChange={(e) => {
                  setSelected(e.target.value);
                  store('workspace', e.target.value);
                }}
              >
                {me.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.role})
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="ml-auto">
            <UserMenu me={me} onSignOut={signOut} />
          </div>
        </header>

        <main id="content" className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
          <div className="space-y-1">
            <nav aria-label="Breadcrumb" className="text-xs text-muted">
              <ol className="flex flex-wrap gap-2">
                <li className="break-all">{workspace?.name ?? 'No workspace'}</li>
                <li aria-hidden="true">/</li>
                <li aria-current="page">{title}</li>
              </ol>
            </nav>
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="max-w-2xl text-sm text-muted">{description}</p>}
          </div>
          {pathname.startsWith('/settings') && workspace && workspace.role !== 'member' && <SettingsTabs />}
          {workspace?.deletionAt && (
            <p role="status" className="rounded-card border border-line bg-surface p-3 text-sm">
              This workspace is read only and will be deleted on {new Date(workspace.deletionAt).toLocaleDateString()}. An Owner can cancel in{' '}
              <Link href="/settings" className="font-medium text-accent underline">Settings</Link>.
            </p>
          )}
          {workspace ? (
            <SessionContext.Provider value={{ me, workspace, reload }}>
              <div key={workspace.id} className="space-y-5">
                {children}
              </div>
            </SessionContext.Provider>
          ) : (
            <EmptyState title="You do not belong to a workspace">Ask an owner or admin for an invitation.</EmptyState>
          )}
        </main>
      </div>
    </div>
  );
}
