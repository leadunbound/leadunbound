import { OwnerOnly } from '@/components/settings/owner-only';
import { Sources } from '@/components/settings/sources';
import { Webhooks } from '@/components/settings/webhooks';

export default function Integrations() {
  return (
    <OwnerOnly>
      <Sources />
      <Webhooks />
    </OwnerOnly>
  );
}
