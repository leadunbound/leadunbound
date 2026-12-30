/**
 * One fetch of a signal source, stored as signals: the same gates, exclusions and storage for every kind.
 * Never retried: a person or the next scheduled run starts it again.
 */
import { countExcluded, exclusionRules, setContext, storeSignal, withContext, type PrismaClient, type Tx } from '@osp/database';
import { excludedBy, type NormalizedSignal } from '@osp/shared';
import { FetchError } from './safe-fetch.js';

export class IngestFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export interface Fetched {
  /** `null` for an item that cannot be used. */
  reports: Array<NormalizedSignal | null>;
  /** What else the job result states. */
  summary: Record<string, number | boolean | null>;
}

interface Fetch {
  kind: 'ted' | 'rss';
  workspaceId: string;
  jobId: string;
  sourceId: string;
  /** The agent run that wants it, if any. */
  runId: string | null;
  /** False while live use of the kind is disabled and there is no test server: nothing is requested. */
  allowed: boolean;
  /** The request and the mapping of its answer. */
  read: (source: { id: string; url: string | null }) => Promise<Fetched>;
}

/** The source, still there and enabled. Checked before the request and again before anything is stored. */
async function sourceOf(tx: Tx, workspaceId: string, id: string, kind: Fetch['kind']) {
  const source = await tx.signalSource.findFirst({ where: { id, workspaceId, kind }, select: { id: true, enabled: true, url: true } });
  if (!source) throw new IngestFailure('source_not_found');
  if (!source.enabled) throw new IngestFailure('source_not_enabled');
  return source;
}

/** An agent's fetch is wanted only while its run is: a pause or the time limit ends it. */
async function stillWanted(tx: Tx, workspaceId: string, runId: string | null) {
  if (!runId) return;
  const run = await tx.agentRun.findFirst({ where: { id: runId, workspaceId, status: { in: ['queued', 'running'] } }, select: { id: true } });
  if (!run) throw new IngestFailure('run_cancelled');
}

export async function ingest(db: PrismaClient, { kind, workspaceId, jobId, sourceId, runId, allowed, read }: Fetch): Promise<void> {
  const context = { workspaceId };
  try {
    if (!allowed) throw new IngestFailure('source_disabled');
    const before = await withContext(db, context, async (tx) => {
      await stillWanted(tx, workspaceId, runId);
      return sourceOf(tx, workspaceId, sourceId, kind);
    });
    const { reports, summary } = await read(before);

    // A full page is several hundred statements: more time than the default, so a busy host does not lose it.
    await db.$transaction(async (tx) => {
      await setContext(tx, context);
      await tx.$queryRaw`SELECT signal_ingest_lock()`;
      await stillWanted(tx, workspaceId, runId);
      // Deleted or disabled while the request was away: nothing from it may be stored.
      const source = await sourceOf(tx, workspaceId, sourceId, kind);
      const rules = await exclusionRules(tx, workspaceId, source.id);
      const excluded = new Map<(typeof rules)[number], number>();
      const settings = await tx.retentionSettings.findFirst({ where: { workspaceId }, select: { signalDays: true } });
      const counts = { received: reports.length, recorded: 0, known: 0, skipped: 0, excluded: 0 };
      const now = new Date();
      for (const report of reports) {
        const rule = report && excludedBy(report, rules);
        if (rule) {
          excluded.set(rule, (excluded.get(rule) ?? 0) + 1);
          counts.excluded++;
          continue;
        }
        const stored =
          report &&
          (await storeSignal(tx, workspaceId, {
            report,
            origin: 'discovered',
            eventAt: report.eventDate ? new Date(report.eventDate) : null,
            place: {
              country: report.country,
              countrySource: report.country && 'stated',
              language: report.language,
              languageSource: report.language && 'stated',
            },
            now,
            signalDays: settings?.signalDays ?? 180,
          }));
        counts[stored ? (stored.created ? 'recorded' : 'known') : 'skipped']++;
      }
      for (const [rule, items] of excluded) await countExcluded(tx, rule.id, items, now);
      // Each rule that kept something out is named with what it kept out.
      const exclusions = [...excluded].map(([{ field, value }, items]) => ({ field, value, items }));
      await tx.job.updateMany({
        where: { id: jobId, status: 'running' },
        data: { status: 'succeeded', result: { ...counts, exclusions, ...summary }, error: null },
      });
    }, { isolationLevel: 'ReadCommitted', timeout: 60_000 });
  } catch (error) {
    const code = error instanceof IngestFailure || error instanceof FetchError ? error.code : 'ingestion_failed';
    console.error(`${kind.toUpperCase()} fetch ${jobId}: ${code}`);
    // A job already ended, by the time limit for one, keeps the reason it ended with.
    await withContext(db, context, (tx) => tx.job.updateMany({ where: { id: jobId, status: 'running' }, data: { status: 'failed', error: code } }));
  }
}
