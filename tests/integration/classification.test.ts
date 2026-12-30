/** PG-11 at ingestion: the source's type first, else the wording rules, never presented as stated. Synthetic only. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, admin, reset, setupOwner, startApp, type App, type Client, type Tenant } from './helpers.js';

let app: App;
let a: Tenant;
let source: string;

beforeAll(async () => {
  app = await startApp();
});
beforeEach(async () => {
  await reset();
  a = await setupOwner(app);
  source = (await call('POST', '/sources', { name: 'Intake', kind: 'manual' })).body.id;
});
afterAll(async () => {
  await app.close();
});

const call = (method: string, path: string, body?: unknown, client: Client = a.owner) =>
  client.request(method, `/api/v1/workspaces/${a.workspaceId}${path}`, body);
let number = 0;
const record = async (title: string, more: Record<string, unknown> = {}) => {
  const response = await call('POST', '/signals', { sourceId: source, title, url: `https://notices.example.test/${++number}`, ...more });
  expect(response.status).toBe(201);
  return response.body;
};

describe('the type of a stored signal', () => {
  it('is the source’s when stated, else a wording rule’s, else unknown, with AI reported as skipped', async () => {
    expect(await record('We are hiring welders', { type: 'expansion' })).toMatchObject({ type: 'expansion', typeBasis: 'stated', aiClassification: 'skipped' });
    expect(await record('We are hiring welders')).toMatchObject({ type: 'hiring', typeBasis: 'rule', aiClassification: 'skipped' });
    expect(await record('Call for tenders', { excerpt: 'We are hiring too' })).toMatchObject({ type: null, typeBasis: null });
    const plain = await record('Synthetic notice');
    expect(plain).toMatchObject({ type: null, typeBasis: null, aiClassification: 'skipped' });
    expect((await call('GET', '/signals?type=hiring')).body.items).toHaveLength(1);
  });

  it('keeps a rule’s guess out of what the source reported, and a correction is stated', async () => {
    const guessed = await record('We are hiring welders');
    const corrected = (await call('PATCH', `/signals/${guessed.id}`, { type: 'funding', country: null, language: null })).body;
    expect(corrected).toMatchObject({ type: 'funding', typeBasis: 'stated', reported: { type: null } });
    const cleared = (await call('PATCH', `/signals/${guessed.id}`, { type: null, country: null, language: null })).body;
    expect(cleared).toMatchObject({ type: null, typeBasis: null });
  });

  it('does not let a guess trigger a type exclusion, which would drop the report', async () => {
    await call('POST', `/sources/${source}/exclusions`, { field: 'type', value: 'hiring' });
    expect(await record('We are hiring welders')).toMatchObject({ type: 'hiring', typeBasis: 'rule' });
  });

  it('refuses a basis without a type, at the database', async () => {
    const plain = await record('Synthetic notice');
    await expect(admin("UPDATE signals SET type_basis = 'rule' WHERE id = $1", [plain.id])).rejects.toThrow(/signals_type_basis/);
  });

  it('lets a Member record a signal and see how it was typed, but not retype it', async () => {
    const member = (await addMember(app, a.owner, a.workspaceId, 'm@example.test', 'member')).client;
    const guessed = await record('We are hiring welders');
    expect((await call('GET', `/signals/${guessed.id}`, undefined, member)).body.typeBasis).toBe('rule');
    expect((await call('PATCH', `/signals/${guessed.id}`, { type: null, country: null, language: null }, member)).status).toBe(403);
  });
});
