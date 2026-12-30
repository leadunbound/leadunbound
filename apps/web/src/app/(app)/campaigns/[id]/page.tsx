import { Outreach } from '@/components/agents/campaign';
export default async function CampaignPage({ params }: { params: Promise<{id:string}> }) { return <Outreach id={(await params).id} />; }
