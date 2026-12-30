import { redirect } from 'next/navigation';

export default async function Agent({ params }: { params: Promise<{ agentId: string }> }) {
  redirect(`/agents/${encodeURIComponent((await params).agentId)}/overview`);
}
