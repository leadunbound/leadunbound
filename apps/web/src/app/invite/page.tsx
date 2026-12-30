'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { LoadingState } from '@/components/ui/states';
import { AuthLayout } from '@/components/auth-layout';
import { Field, Form } from '@/components/ui/form';

export default function Invite() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [signedIn, setSignedIn] = useState<string | null>();
  const [needsSignIn, setNeedsSignIn] = useState(false);

  useEffect(() => {
    // The token travels in the fragment, which browsers do not send to servers.
    setToken(window.location.hash.slice(1));
    api<{ user: { email: string } }>('GET', '/api/v1/me')
      .then((me) => setSignedIn(me.user.email))
      .catch(() => setSignedIn(null));
  }, []);

  if (signedIn === undefined) return <AuthLayout title="Invitation"><LoadingState /></AuthLayout>;
  if (!token) return <AuthLayout title="Invitation">This link has no invitation token.</AuthLayout>;

  return (
    <AuthLayout title="Accept invitation">
      <Form
        submit="Accept"
        onSubmit={async (data) => {
          try {
            const result = await api<{ email: string }>('POST', '/api/v1/invitations/accept', { token, ...data });
            if (!signedIn) await api('POST', '/api/auth/sign-in/email', { email: result.email, password: data.password });
            window.sessionStorage.removeItem('invite');
            router.replace('/dashboard');
          } catch (error) {
            if (error instanceof ApiError && error.code === 'sign_in_required') {
              window.sessionStorage.setItem('invite', token);
              setNeedsSignIn(true);
            }
            throw error;
          }
        }}
      >
        {signedIn ? (
          <p className="text-sm">Signed in as {signedIn}.</p>
        ) : (
          <>
            <Field label="Your name" name="name" autoComplete="name" />
            <Field label="Choose a password" hint="12 characters or more." name="password" type="password" minLength={12} autoComplete="new-password" />
          </>
        )}
      </Form>
      {needsSignIn && (
        <Link href="/login" className="text-sm text-accent underline">
          Sign in to continue
        </Link>
      )}
    </AuthLayout>
  );
}
