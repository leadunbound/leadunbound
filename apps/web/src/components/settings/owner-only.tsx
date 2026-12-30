'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useSession } from '@/components/shell/session';
import { EmptyState } from '@/components/ui/states';
import { Tabs } from '@/components/ui/tabs';

const SECTIONS = [
  ['/settings', 'General'],
  ['/settings/ai', 'AI providers'],
  ['/settings/integrations', 'Integrations'],
  ['/settings/senders', 'Sender'],
  ['/settings/privacy', 'Privacy'],
  ['/settings/audit', 'Audit trail'],
] as const;

export function SettingsTabs() {
  const pathname = usePathname();
  return <Tabs label="Settings sections" items={SECTIONS.map(([href, label]) => ({ href, label, current: pathname === href }))} />;
}

/** Settings the sitemap gives to Owners and Admins. The API refuses the changes; this only avoids offering them. */
export function OwnerOnly({ children }: { children: ReactNode }) {
  const { workspace } = useSession();
  return workspace.role === 'member' ? <EmptyState title="Only an owner or admin can manage these settings" /> : <>{children}</>;
}
