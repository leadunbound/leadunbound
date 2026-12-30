/** PG-16: one read of the RSS or Atom feed whose address the source holds. */
import type { PrismaClient } from '@osp/database';
import { RSS_LIVE_ENABLED } from '@osp/shared';
import { readFeed } from '@osp/shared/rss';
import { IngestFailure, ingest } from './ingest.js';
import { safeFetch, type FetchOptions } from './safe-fetch.js';
import { parseXml } from './safe-xml.js';

/** For tests only: how to reach a fake feed server. No environment variable or file sets it. */
export type RssTestServer = Pick<FetchOptions, 'resolve' | 'dial'>;

export function fetchRss(
  db: PrismaClient,
  workspaceId: string,
  jobId: string,
  input: { sourceId: string },
  runId: string | null,
  testServer?: RssTestServer,
): Promise<void> {
  return ingest(db, {
    kind: 'rss',
    workspaceId,
    jobId,
    sourceId: input.sourceId,
    runId,
    allowed: testServer !== undefined || RSS_LIVE_ENABLED,
    read: async (source) => {
      if (!source.url) throw new IngestFailure('no_feed_address');
      const document = await safeFetch(source.url, { kind: 'feed', resolve: testServer?.resolve, dial: testServer?.dial });
      const feed = readFeed(parseXml(document.text), source.id, document.url);
      if (!feed) throw new IngestFailure('invalid_response');
      return { reports: feed.items, summary: { total: feed.total } };
    },
  });
}
