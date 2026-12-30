import type { IconName } from '@/components/ui/icons';

export interface Module {
  label: string;
  icon: IconName;
  /** Absent until the module is built; it is then shown as unavailable, not linked. */
  href?: string;
}

// CR-001 decision D: nine modules, existing URLs kept.
export const NAVIGATION: { group: string; modules: Module[] }[] = [
  {
    group: 'Discover',
    modules: [
      { label: 'Overview', icon: 'overview', href: '/dashboard' },
      { label: 'Agents', icon: 'agents', href: '/agents' },
      { label: 'Discover', icon: 'discover', href: '/signals' },
      { label: 'Leads', icon: 'leads', href: '/leads' },
    ],
  },
  {
    group: 'Work',
    modules: [
      { label: 'Review queue', icon: 'review', href: '/review' },
      { label: 'Inbox', icon: 'inbox', href: '/inbox' },
      { label: 'Reports', icon: 'reports', href: '/analytics' },
    ],
  },
  {
    group: 'Manage',
    modules: [
      { label: 'Company knowledge', icon: 'knowledge', href: '/knowledge' },
      { label: 'Settings', icon: 'settings', href: '/settings' },
    ],
  },
];

/** What each screen is for, in the words of a first visit. Longest matching path wins. */
const PAGES: ReadonlyArray<readonly [path: string, title: string, description: string]> = [
  ['/dashboard', 'Overview', 'What needs your attention, and what to do next.'],
  ['/onboarding', 'Onboarding', 'Five short steps to your first agent. Nothing is sent from any of them.'],
  ['/activity', 'Activity', 'A record of what happened in this workspace.'],
  ['/agents', 'Agents', 'An agent gathers signals and suggests leads for one ideal customer profile. A person approves before anything is sent.'],
  ['/campaigns', 'Campaigns', 'The message sequences of your agents.'],
  ['/signals', 'Discover', 'Events from your sources that suggest a company may need you. Check the evidence before acting.'],
  ['/leads', 'Leads', 'People and companies on record, and where each one came from.'],
  ['/lists', 'Leads', 'Groups of contacts that you keep by hand.'],
  ['/review', 'Review queue', 'Decide on new leads and message drafts.'],
  ['/inbox', 'Inbox', 'Answers to your messages, and what each one needs from you.'],
  ['/analytics', 'Reports', 'What was sent and what came back.'],
  ['/knowledge', 'Company knowledge', 'What you sell and who you want to reach. Agents and drafts rely on it.'],
  ['/settings/ai', 'Settings', 'Which AI providers may be used, and for what.'],
  ['/settings/integrations', 'Settings', 'Where records come from, and which systems may send them.'],
  ['/settings/senders', 'Settings', 'The mailbox that messages are sent from, and when.'],
  ['/settings/privacy', 'Settings', 'How long records are kept, and who must never be contacted.'],
  ['/settings/audit', 'Settings', 'Every recorded action, with export.'],
  ['/settings', 'Settings', 'Members, your account and this workspace.'],
];

export function pageInfo(pathname: string): { title: string; description: string } {
  const found = PAGES.find(([path]) => pathname === path || pathname.startsWith(`${path}/`));
  return { title: found?.[1] ?? '', description: found?.[2] ?? '' };
}
