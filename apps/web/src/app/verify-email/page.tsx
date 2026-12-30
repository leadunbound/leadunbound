'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { AuthLayout } from '@/components/auth-layout';
import { Form } from '@/components/ui/form';

/** Confirmed by a button, so that a mail scanner that opens the link does not use it up. */
export default function VerifyEmail() {
  const [token, setToken] = useState<string>();
  const [done, setDone] = useState(false);
  useEffect(() => setToken(window.location.hash.slice(1)), []);
  return (
    <AuthLayout title="Verify your email address">
      {token === '' && <p className="text-sm">This link has no verification token.</p>}
      {done ? (
        <p role="status" className="text-sm">Your email address is verified.</p>
      ) : (
        token && (
          <Form
            submit="Confirm address"
            onSubmit={async () => {
              await api('POST', '/api/v1/account/email-verification/confirm', { token });
              setDone(true);
            }}
          >
            <p className="text-sm">Confirm that the message with this link reached your own mailbox.</p>
          </Form>
        )
      )}
      <p className="text-sm">
        <Link href="/dashboard" className="text-accent underline">
          Continue
        </Link>
      </p>
    </AuthLayout>
  );
}
