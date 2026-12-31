/** P04: the front page of a prospective company's own website, on request. Never retried, never another site. */
import { withContext, type PrismaClient } from '@osp/database';
import { pageChunks, pageText } from '@osp/shared';
import { FetchError, safeFetch } from './safe-fetch.js';
import type { WebAccess } from './website-fetch.js';

const sameSite = (url: string, start: string) => {
  const [host, wanted] = [new URL(url).hostname, new URL(start).hostname.replace(/^www\./, '')];
  return host === wanted || host.endsWith(`.${wanted}`);
};

export async function fetchCompany(db: PrismaClient, workspaceId: string, jobId: string, input: { url: string }, { live = false, testServer }: WebAccess = {}): Promise<void> {
  const finish = (data: { status: 'succeeded' | 'failed'; error: string | null; result?: object }) =>
    withContext(db, { workspaceId }, (tx) => tx.job.updateMany({ where: { id: jobId, status: 'running' }, data }));
  if (!live && !testServer) return void (await finish({ status: 'failed', error: 'fetching_off' }));
  try {
    const document = await safeFetch(input.url, { kind: 'page', resolve: testServer?.resolve, dial: testServer?.dial });
    // A source's authorization does not cover another publisher.
    if (!sameSite(document.url, input.url)) return void (await finish({ status: 'failed', error: 'other_site' }));
    const pages = pageChunks(pageText(document.text, document.contentType));
    if (!pages.length) return void (await finish({ status: 'failed', error: 'no_text' }));
    await finish({ status: 'succeeded', error: null, result: { url: document.url, retrievedAt: new Date().toISOString(), pages } });
  } catch (error) {
    const code = error instanceof FetchError ? error.code : 'fetch_failed';
    console.error(`Company fetch ${jobId}: ${code}`);
    await finish({ status: 'failed', error: code });
  }
}
