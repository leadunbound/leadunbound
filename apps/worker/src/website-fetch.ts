/** SF-10: the text of the workspace's own website, kept on the job until it is analysed. Never retried. */
import { withContext, type PrismaClient } from '@osp/database';
import { pageChunks, pageText } from '@osp/shared';
import { FetchError, safeFetch, type FetchOptions } from './safe-fetch.js';

/** For tests only: how to reach a fake website. No environment variable or file sets it. */
export type WebTestServer = Pick<FetchOptions, 'resolve' | 'dial'>;

/** Server setting `ENRICHMENT_LIVE_ENABLED`. Off, only a test server may be asked: nothing is looked up or sent. */
export interface WebAccess {
  live?: boolean;
  testServer?: WebTestServer;
}

export async function fetchWebsite(db: PrismaClient, workspaceId: string, jobId: string, input: { url: string }, { live = false, testServer }: WebAccess = {}): Promise<void> {
  const finish = (data: { status: 'succeeded' | 'failed'; error: string | null; result?: object }) =>
    withContext(db, { workspaceId }, (tx) => tx.job.updateMany({ where: { id: jobId, status: 'running' }, data }));
  // Checked here as well as when asked: a queued job may outlive the setting.
  if (!live && !testServer) return void (await finish({ status: 'failed', error: 'fetching_off' }));
  try {
    const document = await safeFetch(input.url, { kind: 'page', resolve: testServer?.resolve, dial: testServer?.dial });
    const pages = pageChunks(pageText(document.text, document.contentType));
    if (!pages.length) return void (await finish({ status: 'failed', error: 'no_text' }));
    await finish({ status: 'succeeded', error: null, result: { url: input.url, retrievedAt: new Date().toISOString(), pages } });
  } catch (error) {
    const code = error instanceof FetchError ? error.code : 'fetch_failed';
    console.error(`Website fetch ${jobId}: ${code}`);
    await finish({ status: 'failed', error: code });
  }
}
