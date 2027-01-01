/** The CLI wrappers fail closed: what they make of each thing a CLI may print. A script stands in for the CLI. */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type Outcome = { answer?: unknown; failed?: boolean };
type Wrapper = { run: (job: object, options: object) => Promise<Outcome> };

let directory: string;
let claude: Wrapper;
let codex: Wrapper;
const load = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), path)).href) as Promise<Wrapper>;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'wrappers-'));
  writeFileSync(join(directory, 'models.json'), JSON.stringify({ models: [{ slug: 'known' }] }));
  writeFileSync(join(directory, 'features.json'), '["shell_tool"]');
  claude = await load('apps/local-agent-runner/cli/claude/claude.mjs');
  codex = await load('apps/local-agent-runner/cli/codex/codex.mjs');
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const job = { model: 'known', instructions: 'i', evidence: [], outputSchema: {} };
function printing(stdout: string, code = 0): string {
  const path = join(directory, `cli-${crypto.randomUUID()}`);
  // A shell script, not Node: the cases below start many of them.
  writeFileSync(`${path}.out`, stdout);
  writeFileSync(path, `#!/bin/sh\ncat >/dev/null\ncat "$0.out"\nexit ${code}\n`);
  chmodSync(path, 0o700);
  return path;
}
const jsonl = (events: unknown[]) => events.map((event) => `${JSON.stringify(event)}\n`).join('');
const cli = (events: unknown[], code = 0) => printing(jsonl(events), code);

/** A good run with one bad line put before it, inside it, after it, and after it without a newline. */
const spoiled = (good: unknown[], bad: string) => [
  `${bad}\n${jsonl(good)}`,
  `${jsonl(good.slice(0, -1))}${bad}\n${jsonl(good.slice(-1))}`,
  `${jsonl(good)}${bad}\n`,
  `${jsonl(good)}${bad}`,
];
const MALFORMED = ['{broken', '{"type":"result"', 'plain text'];
const NOT_EVENTS = ['null', 'true', '7', '"text"', '[]', '{}', '{"type":null}', '{"type":7}'];

describe('the Claude Code wrapper', () => {
  const init = { type: 'system', subtype: 'init', tools: ['StructuredOutput'], mcp_servers: [] };
  const result = { type: 'result', is_error: false, structured_output: { a: 1 }, usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 } };
  const outcome = (events: unknown[], code = 0, over: object = {}) => claude.run({ ...job, ...over }, { bin: cli(events, code), cwd: directory });

  it('passes on a structured answer with all its input tokens', async () => {
    expect(await outcome([init, result])).toEqual({ answer: { output: { a: 1 }, usage: { inputTokens: 5, outputTokens: 4 } } });
  });

  it('fails when a tool or server is there, is asked for, or the CLI did not say what it had', async () => {
    for (const events of [
      [{ ...init, tools: ['StructuredOutput', 'Bash'] }, result],
      [{ ...init, mcp_servers: [{ name: 'x' }] }, result],
      [init, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }, result],
      [result],
      [init],
      [init, { ...result, is_error: true, result: 'rate limited' }],
    ]) {
      expect(await outcome(events), JSON.stringify(events)).toEqual({ failed: true });
    }
    expect(await outcome([init, result], 1)).toEqual({ failed: true });
  });

  it('reports a sign-in it cannot use, and an answer without structure', async () => {
    const expired = { answer: { error: 'auth_expired' } };
    expect(await outcome([init, { type: 'system', subtype: 'api_retry', error: 'authentication_failed' }])).toEqual(expired);
    expect(await outcome([init, { type: 'result', is_error: true, result: 'Not logged in · Please run /login' }], 1)).toEqual(expired);
    expect(await outcome([init, { type: 'result', is_error: false, result: 'text' }])).toEqual({ answer: {} });
  });

  it('fails on a line that is not an event, wherever it is', async () => {
    const good = [init, result];
    for (const bad of [...MALFORMED, ...NOT_EVENTS, '{"type":"assistant","message":{"content":"x"}}', '{"type":"assistant","message":{"content":[null]}}']) {
      await Promise.all(spoiled(good, bad).map(async (stdout) => expect(await claude.run(job, { bin: printing(stdout), cwd: directory }), stdout).toEqual({ failed: true })));
    }
    expect(await claude.run(job, { bin: printing(`\n${jsonl(good)}\n`), cwd: directory })).toHaveProperty('answer.output');
  });

  it('refuses a model name that could pass for an option', async () => {
    expect(await outcome([init, result], 0, { model: '--dangerously-skip-permissions' })).toEqual({ failed: true });
  });
});

describe('the Codex wrapper', () => {
  const said = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
  const done = { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 4 } };
  const outcome = (events: unknown[], code = 0, over: object = {}) =>
    codex.run({ ...job, ...over }, { bin: cli(events, code), cwd: directory, dir: directory, home: join(directory, 'home') });

  it('passes on the final structured message and its usage', async () => {
    expect(await outcome([{ type: 'item.completed', item: { type: 'reasoning' } }, said('{"a":1}'), done])).toEqual({ answer: { output: { a: 1 }, usage: { inputTokens: 2, outputTokens: 4 } } });
  });

  it('fails on anything it did beyond answering', async () => {
    for (const type of ['command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'tool_call', 'something_new']) {
      expect(await outcome([{ type: 'item.started', item: { type } }, said('{"a":1}'), done]), type).toEqual({ failed: true });
    }
    expect(await outcome([said('{"a":1}'), done], 1)).toEqual({ failed: true });
    expect(await outcome([done])).toEqual({ failed: true });
  });

  it('reports a refused sign-in, and an answer that is not JSON', async () => {
    expect(await outcome([{ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized: x' } }], 1)).toEqual({ answer: { error: 'auth_expired' } });
    expect(await outcome([said('done'), done])).toEqual({ answer: {} });
  });

  it('fails on a line that is not an event, wherever it is', async () => {
    const good = [said('{"a":1}'), done];
    const run = (stdout: string) => codex.run(job, { bin: printing(stdout), cwd: directory, dir: directory, home: join(directory, 'home') });
    for (const bad of [...MALFORMED, ...NOT_EVENTS, '{"type":"item.completed","item":null}', '{"type":"item.completed","item":"x"}', '{"type":"item.completed"}']) {
      await Promise.all(spoiled(good, bad).map(async (stdout) => expect(await run(stdout), stdout).toEqual({ failed: true })));
    }
    expect(await run(`\n${jsonl(good)}\n`)).toHaveProperty('answer.output');
  });

  it('refuses a model that its lockdown does not cover', async () => {
    for (const model of ['unknown', '--yolo']) expect(await outcome([said('{}'), done], 0, { model })).toEqual({ failed: true });
  });
});
