import { Conversation } from '@/components/inbox/inbox';
export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) { return <Conversation id={(await params).id} />; }
