import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from './generated/client.js';

export { Prisma, PrismaClient };
export type { Role, JobStatus } from './generated/client.js';
export * from './tenant.js';
export * from './signals.js';

/** G12: every wait the database is asked for ends. */
export const DB_LIMITS = { acquireTimeoutMs: 5000, lockTimeoutMs: 10_000, statementTimeoutMs: 30_000, idleInTransactionMs: 30_000 } as const;

export function createClient(connectionString: string, options: { max?: number; acquireTimeoutMs?: number; statementTimeoutMs?: number } = {}): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.acquireTimeoutMs ?? DB_LIMITS.acquireTimeoutMs,
    lock_timeout: DB_LIMITS.lockTimeoutMs,
    statement_timeout: options.statementTimeoutMs ?? DB_LIMITS.statementTimeoutMs,
    idle_in_transaction_session_timeout: DB_LIMITS.idleInTransactionMs,
  });
  return new PrismaClient({ adapter });
}

const BUSY = /\b(55P03|57014|25P03|P2024|P2028)\b|lock timeout|statement timeout|timeout exceeded when trying to connect|Unable to start a transaction/;

/** A limit above ended the work: nothing was written, and the same request may succeed later. */
export function isBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, meta, cause } = error as Error & { code?: unknown; meta?: unknown; cause?: unknown };
  return BUSY.test(`${String(code)} ${error.message} ${JSON.stringify(meta ?? null)}`) || isBusy(cause);
}
export * from './restore-guard.js';
