import { notFound } from 'next/navigation';
import { AgentScreen } from '@/components/agents/detail';
import { TABS, type Tab } from '@/lib/agents';

export default async function AgentTab({ params }: { params: Promise<{ agentId: string; tab: string }> }) {
  const { agentId, tab } = await params;
  if (!Object.hasOwn(TABS, tab)) notFound();
  return <AgentScreen agentId={agentId} tab={tab as Tab} />;
}
