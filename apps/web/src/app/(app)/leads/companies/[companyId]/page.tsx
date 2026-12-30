import { CompanyScreen } from '@/components/leads/companies';

export default async function Company({ params }: { params: Promise<{ companyId: string }> }) {
  return <CompanyScreen companyId={(await params).companyId} />;
}
