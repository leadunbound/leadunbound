/** G13: every read of workspace data waits for a membership change and then answers by the new one. Synthetic only. */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { urls } from './env.js';
import { addMember, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let reader: { client: Client; userId: string };
let paths: string[];
let managerPaths: string[];

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  reader = await addMember(app, a.owner, a.workspaceId, 'reader@example.test', 'admin');
  const source = await made('/sources', { name: 'Intake', kind: 'manual' });
  const signal = await made('/signals', { sourceId: source, title: 'Synthetic notice', url: 'https://notices.example.test/1' });
  const company = await made(`/signals/${signal}/convert`, { name: 'Synthetic Works' });
  await made('/business-profile', { add: [{ kind: 'context', content: 'Synthetic context' }] }, 'PATCH');
  const icp = await made('/icps', { name: 'ICP', criteria: { titles: ['Buyer'], countries: ['DE'], industries: [], companyTypes: [], companySizes: [] } });
  const agent = await made('/agents', { name: 'Agent', icpId: icp, sources: [{ sourceId: source }] });
  paths = [
    '/business-profile',
    '/icps',
    `/icps/${icp}/versions`,
    '/signals',
    `/signals/${signal}`,
    '/companies',
    `/companies/${company}`,
    '/sources',
    `/sources/${source}`,
    '/activity',
    '/members',
    '/ownership-offers',
    '/agents',
    `/agents/${agent}`,
  ];
  managerPaths = ['/retention', '/providers', '/ai/routes', '/ai/settings', '/ai/usage', '/invitations'];
});
afterAll(async () => {
  await app.close();
});

const call = (method: string, path: string, body?: unknown, client: Client = a.owner) =>
  client.request(method, `/api/v1/workspaces/${a.workspaceId}${path}`, body);
async function made(path: string, body: unknown, method = 'POST'): Promise<string> {
  const response = await call(method, path, body);
  expect(response.status, `${method} ${path}`).toBeLessThan(300);
  return response.body.id;
}

/** Sends the requests while a membership change holds the workspace lock, and returns what they answer after it. */
async function duringChange(sql: string, requested: string[]) {
  const holder = new pg.Client({ connectionString: urls.admin });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [a.workspaceId]);
    await holder.query(sql, [reader.userId]);
    let settled = 0;
    const requests = requested.map((path) => call('GET', path, undefined, reader.client).finally(() => (settled += 1)));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled, 'answered before the change committed').toBe(0);
    await holder.query('COMMIT');
    const responses = await Promise.all(requests);
    return requested.map((path, index) => [path, responses[index]!.status]);
  } finally {
    await holder.end();
  }
}

describe('a read that meets a membership change', () => {
  it('works while the membership stands', async () => {
    for (const path of [...paths, ...managerPaths]) expect((await call('GET', path, undefined, reader.client)).status, path).toBe(200);
  });

  it('waits for a removal and then refuses', async () => {
    const all = [...paths, ...managerPaths];
    expect(await duringChange('DELETE FROM memberships WHERE user_id = $1', all)).toEqual(all.map((path) => [path, 404]));
  });

  it('waits for a demotion and then answers by the new role', async () => {
    const answers = await duringChange("UPDATE memberships SET role = 'member' WHERE user_id = $1", [...paths, ...managerPaths]);
    expect(answers).toEqual([...paths.map((path) => [path, 200]), ...managerPaths.map((path) => [path, 403])]);
  });
});
