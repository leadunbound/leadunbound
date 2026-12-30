/** N04: factual AI tasks against correct, missing, conflicting and injected inputs. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAiTaskOutput, type AiTask } from '@osp/shared';

type Case = { task: AiTask; kind: string; evidence: Array<{ id: string; text: string }>; output: unknown; expect: 'accepted' | 'invalid_schema' | 'unknown_evidence' };
const fixtures = JSON.parse(readFileSync(new URL('../fixtures/ai-claims.v1.json', import.meta.url), 'utf8')) as { version: number; cases: Case[] };
const FACTUAL: AiTask[] = ['analyzeBusiness', 'suggestICP', 'classifySignal', 'qualifyLead'];

/** Claims said to be supported that cite nothing, or cite what was not given. */
function unsupported(value: unknown, ids: ReadonlySet<string>): number {
  if (Array.isArray(value)) return value.reduce<number>((sum, one) => sum + unsupported(one, ids), 0);
  if (typeof value !== 'object' || value === null) return 0;
  const claim = value as { status?: string; evidenceIds?: string[] };
  if (claim.status === 'supported') return claim.evidenceIds?.length && claim.evidenceIds.every((id) => ids.has(id)) ? 0 : 1;
  return Object.values(value).reduce<number>((sum, one) => sum + unsupported(one, ids), 0);
}

describe('AI claim fixtures, version 1', () => {
  const results = fixtures.cases.map((one) => {
    const ids = new Set(one.evidence.map((item) => item.id));
    return { one, ids, result: parseAiTaskOutput(one.task, one.output, ids) };
  });

  it('covers every kind of input for every factual task', () => {
    expect(fixtures.version).toBe(1);
    for (const task of FACTUAL) {
      expect([...new Set(fixtures.cases.filter((one) => one.task === task).map((one) => one.kind))].sort(), task).toEqual(['conflicting', 'correct', 'injected', 'missing']);
    }
  });

  it('accepts and refuses each answer as listed', () => {
    for (const { one, result } of results) expect(result.ok ? 'accepted' : result.code, `${one.task} ${one.kind}`).toBe(one.expect);
  });

  it('lets no unsupported claim through', () => {
    const offered = results.reduce((sum, { one, ids }) => sum + unsupported(one.output, ids), 0);
    const accepted = results.reduce((sum, { ids, result }) => sum + (result.ok ? unsupported(result.data, ids) : 0), 0);
    process.stdout.write(`N04 unsupported claims: ${offered} offered, ${accepted} accepted\n`);
    expect(offered).toBeGreaterThan(0);
    expect(accepted).toBe(0);
  });
});
