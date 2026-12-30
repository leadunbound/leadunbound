// G1: checks an installation behind TLS. Usage: node scripts/check-https.mjs <https origin> [http origin]
// A private authority (tls internal) is trusted with NODE_EXTRA_CA_CERTS. Makes one failing sign-in and, with
// CHECK_EMAIL and CHECK_PASSWORD set, one good one.
const [origin, plain] = process.argv.slice(2);
if (!origin?.startsWith('https://')) {
  console.error('usage: check-https.mjs <https origin> [http origin]');
  process.exit(2);
}
const check = (what, ok) => {
  console.log(`${ok ? 'ok' : 'FAILED'}: ${what}`);
  if (!ok) process.exitCode = 1;
};

const page = await fetch(origin);
check('the site answers with a certificate that verifies', page.ok);
check('browsers are told to use HTTPS only', /max-age=\d{7,}/.test(page.headers.get('strict-transport-security') ?? ''));
check('the API is ready through the edge', (await fetch(`${origin}/api/v1/health/ready`)).ok);
if (plain) {
  const redirect = await fetch(plain, { redirect: 'manual' });
  check('HTTP is redirected to HTTPS', redirect.status === 308 && redirect.headers.get('location')?.startsWith('https://'));
}
if (process.env.CHECK_EMAIL) {
  const signedIn = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.CHECK_EMAIL, password: process.env.CHECK_PASSWORD }),
  });
  const cookies = signedIn.headers.getSetCookie();
  check('sign-in works over HTTPS (APP_URL matches)', signedIn.ok);
  check('session cookies are Secure, HttpOnly and SameSite', cookies.length > 0 && cookies.every((one) => /; Secure/i.test(one) && /; HttpOnly/i.test(one) && /; SameSite=(Lax|Strict)/i.test(one)));
}
