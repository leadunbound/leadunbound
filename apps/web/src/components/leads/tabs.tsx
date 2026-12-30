import { Tabs } from '@/components/ui/tabs';

export const link = 'link-button';

export function LeadTabs({ current }: { current: 'contacts' | 'companies' | 'lists' }) {
  return (
    <Tabs
      label="Lead sections"
      items={(
        [
          ['contacts', '/leads', 'Contacts'],
          ['companies', '/leads/companies', 'Companies'],
          ['lists', '/lists', 'Lists'],
        ] as const
      ).map(([key, href, label]) => ({ href, label, current: key === current }))}
    />
  );
}
