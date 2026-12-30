'use client';

import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { AuthLayout } from '@/components/auth-layout';
import { Field, Form } from '@/components/ui/form';

export default function Setup() {
  const router = useRouter();
  return (
    <AuthLayout title="Create the first owner">
      <p className="text-sm">
        Run <code>bootstrap:token</code> on the server, then paste the one-time token here.
      </p>
      <Form
        submit="Create owner"
        onSubmit={async (data) => {
          await api('POST', '/api/v1/setup', data);
          await api('POST', '/api/auth/sign-in/email', { email: data.email, password: data.password });
          // A new installation starts in guided setup, which has its own way to the dashboard.
          router.replace('/onboarding');
        }}
      >
        <Field label="Setup token" name="token" type="password" autoComplete="off" />
        <Field label="Your name" name="name" autoComplete="name" />
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" hint="12 characters or more." name="password" type="password" minLength={12} autoComplete="new-password" />
        <Field label="Workspace name" name="workspaceName" />
      </Form>
    </AuthLayout>
  );
}
