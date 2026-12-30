import { SetupError, issueBootstrapToken } from '@osp/auth';
import { createClient } from '@osp/database';
import { requireEnv } from '@osp/shared';

const db = createClient(requireEnv(process.env, 'DATABASE_URL'), { max: 1 });
try {
  const token = await issueBootstrapToken(db);
  const appUrl = requireEnv(process.env, 'APP_URL');
  console.log(`One-time setup token (valid 60 minutes):\n\n  ${token}\n\nOpen ${new URL('/setup', appUrl).href} and paste it.`);
} catch (error) {
  console.error(error instanceof SetupError ? error.message : 'Could not issue a setup token');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
