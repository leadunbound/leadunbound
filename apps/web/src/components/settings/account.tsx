'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Form } from '@/components/ui/form';
import { InlineError } from '@/components/ui/states';
import { api } from '@/lib/api';

export function Account() {
  const [account, setAccount] = useState<{ email: string; emailVerified: boolean }>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  // Emptied by replacing the form, so that a password does not stay on screen.
  const [round, setRound] = useState(0);
  useEffect(() => {
    api<{ email: string; emailVerified: boolean }>('GET', '/api/v1/me/account').then(setAccount, (e: Error) => setError(e.message));
  }, []);

  return (
    <Card title="Your account">
      <InlineError message={error} />
      {account && (
        <p className="text-sm break-words">
          {account.email}: {account.emailVerified ? 'address verified' : 'address not verified'}
        </p>
      )}
      {account && !account.emailVerified && (
        <Button
          variant="secondary"
          onClick={() =>
            void api('POST', '/api/v1/me/email-verification').then(
              () => setStatus('If this installation can send mail, a verification link is on its way.'),
              (e: Error) => setError(e.message),
            )
          }
        >
          Send verification link
        </Button>
      )}
      <Form
        key={round}
        submit="Change password"
        onSubmit={async (data) => {
          setStatus('');
          await api('POST', '/api/v1/me/password', data);
          setStatus('Password changed. Your other sessions have ended.');
          setRound((n) => n + 1);
        }}
      >
        <Field label="Current password" name="current" type="password" autoComplete="current-password" />
        <Field label="New password" hint="12 characters or more." name="password" type="password" minLength={12} autoComplete="new-password" />
      </Form>
      <p role="status" className="text-sm">{status}</p>
    </Card>
  );
}
