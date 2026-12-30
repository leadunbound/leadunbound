// Runs inside a container on the Compose network and signs in wrongly through the edge.
// Usage: node scripts/check-edge-rate-limit.mjs <label> <holdSeconds>
import { networkInterfaces } from 'node:os';

const [label = 'client', hold = '0'] = process.argv.slice(2);
const own = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address;
const statuses = [];
for (let i = 0; i < 13; i++) {
  const response = await fetch('http://edge:8080/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      origin: process.env.APP_URL,
      'content-type': 'application/json',
      // Forged on every request; none of it may create a new bucket.
      'x-forwarded-for': `203.0.113.${i}`,
      'x-osp-client-ip': `198.51.100.${i}`,
    },
    body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong-password-value' }),
  });
  statuses.push(response.status);
}
console.log(`${label} ${own}: ${statuses.join(' ')}`);
const expected = [...Array(10).fill(401), ...Array(3).fill(429)].join(' ');
if (statuses.join(' ') !== expected) process.exitCode = 1;
await new Promise((resolve) => setTimeout(resolve, Number(hold) * 1000));
