import { Suspense } from 'react';
import { Onboarding } from '@/components/overview/onboarding';

export default function OnboardingPage() {
  return (
    <Suspense>
      <Onboarding />
    </Suspense>
  );
}
