'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { AuthLayout } from '@/components/auth-layout';
import { Field, Form } from '@/components/ui/form';

export default function ChoosePassword() {
  const [token, setToken] = useState<string>();
  const [done, setDone] = useState(false);
  // The token travels in the fragment, which browsers do not send to servers.
  useEffect(() => setToken(window.location.hash.slice(1)), []);
  return (
    <AuthLayout title="Choose a new password">
      {token === '' && <p className="text-sm">This link has no reset token.</p>}
      {done ? (
        <p role="status" className="text-sm">Your password is changed and every session has ended.</p>
      ) : (
        token && (
          <Form
            submit="Change password"
            onSubmit={async (data) => {
              await api('POST', '/api/v1/account/password-reset/confirm', { token, ...data });
              setDone(true);
            }}
          >
            <Field label="New password" hint="12 characters or more." name="password" type="password" minLength={12} autoComplete="new-password" />
          </Form>
        )
      )}
      <p className="text-sm">
        <Link href={done ? '/login' : '/password-reset'} className="text-accent underline">
          {done ? 'Sign in' : 'Ask for a new link'}
        </Link>
      </p>
    </AuthLayout>
  );
}
