import { Senders } from '@/components/agents/campaign';
import { OwnerOnly } from '@/components/settings/owner-only';
export default function SenderSettings() { return <OwnerOnly><Senders /></OwnerOnly>; }
