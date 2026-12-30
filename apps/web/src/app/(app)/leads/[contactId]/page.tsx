import { ContactScreen } from '@/components/leads/contact-detail';

export default async function Contact({ params }: { params: Promise<{ contactId: string }> }) {
  return <ContactScreen contactId={(await params).contactId} />;
}
