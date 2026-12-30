/** PG-08: one page of a TED search. */
import type { PrismaClient } from '@osp/database';
import { TED_SEARCH_URL, mapTedNotice, readTedResponse, tedSearchBody } from '@osp/shared/ted';
import { IngestFailure, ingest } from './ingest.js';
import { safeFetch, type FetchOptions } from './safe-fetch.js';

/** For tests only: a fake server's address and how to reach it. No environment variable or file sets it. */
export type TedTestServer = { url: string } & Pick<FetchOptions, 'resolve' | 'dial'>;

export interface TedJobInput {
  sourceId: string;
  query: string;
  page: number;
}

export function fetchTed(
  db: PrismaClient,
  workspaceId: string,
  jobId: string,
  input: TedJobInput,
  runId: string | null,
  options: { live?: boolean; testServer?: TedTestServer } = {},
): Promise<void> {
  const { live = false, testServer } = options;
  return ingest(db, {
    kind: 'ted',
    workspaceId,
    jobId,
    sourceId: input.sourceId,
    runId,
    allowed: testServer !== undefined || live,
    read: async (source) => {
      const document = await safeFetch(testServer?.url ?? TED_SEARCH_URL, {
        kind: 'json',
        post: tedSearchBody(input.query, input.page),
        resolve: testServer?.resolve,
        dial: testServer?.dial,
      });
      const found = readTedResponse(document.text);
      if (!found) throw new IngestFailure('invalid_response');
      return { reports: found.notices.map((notice) => mapTedNotice(notice, source.id)), summary: { total: found.total, timedOut: found.timedOut } };
    },
  });
}
