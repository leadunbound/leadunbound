import { Suspense } from 'react';
import { Wizard } from '@/components/agents/wizard';

export default function NewAgent() {
  return (
    <Suspense>
      <Wizard />
    </Suspense>
  );
}
