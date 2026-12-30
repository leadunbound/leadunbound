import { Audit } from '@/components/reports/audit';
import { OwnerOnly } from '@/components/settings/owner-only';
export default function AuditPage() { return <OwnerOnly><Audit /></OwnerOnly>; }
