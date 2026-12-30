'use client';

import { Entries } from '@/components/knowledge/entries';
import { KnowledgeProvider } from '@/components/knowledge/profile';
import { Website } from '@/components/knowledge/website';
import { ChoiceCards } from '@/components/ui/choice-cards';
import { useDraft } from '@/components/ui/draft';

const PATHS = [
  { value: 'manual', title: 'Type it yourself', purpose: 'Add what you sell, to whom and why, in your own words.', needs: 'Needs: nothing else.', availability: 'Works now.' },
  { value: 'website', title: 'From your website', purpose: 'The website is read and statements are proposed for you to check.', needs: 'Needs: your website address and an enabled AI provider.', availability: 'Nothing is saved until you accept it.' },
];

/** The first step: two ways to the same entries. Both stay loaded, so switching loses nothing. */
export function KnowledgeStep() {
  const path = useDraft('knowledge-path', 'manual');
  return (
    <KnowledgeProvider>
      <ChoiceCards legend="How do you want to add your company information?" name="path" choices={PATHS} value={path.value} onChange={path.set} />
      <div hidden={path.value !== 'website'}>
        <Website providerHref="/onboarding?step=provider" />
      </div>
      <Entries adding={path.value === 'manual'} />
    </KnowledgeProvider>
  );
}
