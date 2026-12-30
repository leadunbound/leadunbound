import { OwnerOnly } from '@/components/settings/owner-only';
import { Privacy } from '@/components/settings/privacy';

export default function PrivacySettings() {
  return (
    <OwnerOnly>
      <Privacy />
    </OwnerOnly>
  );
}
