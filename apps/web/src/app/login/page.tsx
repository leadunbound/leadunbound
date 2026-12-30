'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { AuthLayout } from '@/components/auth-layout';
import { Field, Form } from '@/components/ui/form';

export default function Login() {
  const router = useRouter();
  return (
    <AuthLayout title="Sign in">
      <Form
        submit="Sign in"
        onSubmit={async (data) => {
          await api('POST', '/api/auth/sign-in/email', data);
          // An invitation opened before signing in resumes here.
          const invite = window.sessionStorage.getItem('invite');
          router.replace(invite ? `/invite#${invite}` : '/dashboard');
        }}
      >
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
      </Form>
      <p className="text-sm">
        <Link href="/password-reset" className="text-accent underline">
          Forgot your password?
        </Link>
      </p>
      <p className="text-sm">New accounts are created by invitation only.</p>
    </AuthLayout>
  );
}
