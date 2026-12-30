import { Entries } from '@/components/knowledge/entries';
import { Icps } from '@/components/knowledge/icps';
import { KnowledgeProvider } from '@/components/knowledge/profile';
import { Website } from '@/components/knowledge/website';

export default function Knowledge() {
  return (
    <>
      <KnowledgeProvider>
        <Website />
        <Entries />
      </KnowledgeProvider>
      <Icps />
    </>
  );
}
