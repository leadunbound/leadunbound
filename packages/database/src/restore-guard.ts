/**
 * R-39: whether this database may be used. It may when it is new, when it has counted at least as far as the marker
 * kept outside it, or when an operator has just reconciled or adopted it. Anything else is taken to be a restore.
 */
import type { PrismaClient } from './generated/client.js';

/** Somewhere a restore of the database does not reach (Valkey). */
export interface Marker {
  get(): Promise<string | null>;
  set(value: string): Promise<unknown>;
}
export const MARKER_KEY = 'osp:installation';

export async function installationHeld(db: PrismaClient, marker: Marker): Promise<boolean> {
  // Read before the database, so that another process advancing in between cannot look like a step back.
  const seen = await marker.get();
  const [state] = await db.$queryRaw<{ epoch: string; sequence: bigint; adopt: boolean; used: boolean }[]>`SELECT * FROM installation_read()`;
  if (state!.used && !state!.adopt) {
    const [epoch, sequence] = seen?.split(':') ?? [];
    if (epoch !== state!.epoch || !sequence || state!.sequence < BigInt(sequence)) return true;
  }
  const [next] = await db.$queryRaw<{ sequence: bigint }[]>`SELECT installation_advance(${state!.adopt}) AS sequence`;
  await marker.set(`${state!.epoch}:${next!.sequence}`);
  return false;
}

/**
 * Asks at most once in `everyMs`. Held until the first answer, and kept as it was while the question cannot be asked.
 */
export function restoreGuard(db: PrismaClient, marker: Marker, everyMs = 5000): () => Promise<boolean> {
  let held = true;
  let next = 0;
  let asking: Promise<void> | undefined;
  return async () => {
    if (Date.now() >= next) {
      asking ??= installationHeld(db, marker)
        .then((answer) => {
          if (answer && !held) console.error('This database looks restored: held until reconciled (docs/BACKUP-RESTORE.md)');
          held = answer;
          next = Date.now() + everyMs;
        })
        .catch(() => console.error('The restore check could not run'))
        .finally(() => (asking = undefined));
      await asking;
    }
    return held;
  };
}
