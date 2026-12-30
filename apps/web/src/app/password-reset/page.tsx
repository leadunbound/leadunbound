'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { AuthLayout } from '@/components/auth-layout';
import { Field, Form } from '@/components/ui/form';

export default function PasswordReset() {
  const [asked, setAsked] = useState(false);
  return (
    <AuthLayout title="Reset your password">
      {asked ? (
        // The same whether or not the address has an account.
        <p role="status" className="text-sm">
          If that address has an account and this installation can send mail, a link is on its way. It works once, for 30 minutes.
        </p>
      ) : (
        <Form
          submit="Send reset link"
          onSubmit={async (data) => {
            await api('POST', '/api/v1/account/password-reset', data);
            setAsked(true);
          }}
        >
          <Field label="Email" name="email" type="email" autoComplete="email" />
        </Form>
      )}
      <p className="text-sm">
        <Link href="/login" className="text-accent underline">
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
