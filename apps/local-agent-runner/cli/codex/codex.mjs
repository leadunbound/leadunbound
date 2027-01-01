/**
 * The Codex CLI, unmodified, with every tool it will give up switched off (lockdown.mjs). It signs in by whatever the
 * CLI itself supports: this wrapper reads no credential.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTH_EXPIRED, FAILED, INVALID, count, drive, isModel, main } from '../common.mjs';

const BIN = '/opt/cli/node_modules/.bin/codex';
/** An answer, its reasoning and the CLI's own warnings. Anything else means it tried to act. */
const ALLOWED_ITEMS = new Set(['agent_message', 'reasoning', 'error']);

export const codexArgs = (job, { schema, dir, features }) => [
  'exec', '--json', '--output-schema', schema, '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
  '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', `model_catalog_json=${JSON.stringify(join(dir, 'models.json'))}`,
  ...features.flatMap((feature) => ['--disable', feature]),
  '--model', job.model, '-',
];

const signedOut = (text) => /401 unauthorized|not logged in|log ?in again|token (has |is )?expired|refresh token/i.test(String(text));

export function run(job, { bin = BIN, env = process.env, cwd = '/work', dir = '/opt/cli', home = join(process.env.HOME ?? '/home/job', '.codex'), extra = [] } = {}) {
  const features = JSON.parse(readFileSync(join(dir, 'features.json'), 'utf8'));
  const known = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')).models.map((model) => model.slug);
  // A model outside the catalog would bring its own, unchecked, set of tools.
  if (!isModel(job.model) || !known.includes(job.model)) return Promise.resolve(FAILED);
  mkdirSync(home, { recursive: true });
  const schema = join(cwd, 'schema.json');
  writeFileSync(schema, JSON.stringify(job.outputSchema));
  const args = codexArgs(job, { schema, dir, features });
  args.splice(-1, 0, ...extra);
  let answer;
  let usage;
  let failure;
  return drive(bin, args, {
    env: { ...env, CODEX_HOME: home, TMPDIR: cwd },
    cwd,
    input: `${job.instructions}\n\n${JSON.stringify({ evidence: job.evidence })}`,
    read(event) {
      if (('item' in event || event.type.startsWith('item.')) && !ALLOWED_ITEMS.has(event.item?.type)) return FAILED;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      if (event.type === 'turn.completed') usage = event.usage;
      if (event.type === 'turn.failed' || event.type === 'error') failure = event.error?.message ?? event.message ?? 'failed';
      return undefined;
    },
    end(code) {
      if (failure !== undefined && signedOut(failure)) return AUTH_EXPIRED;
      if (code !== 0 || failure !== undefined || answer === undefined) return FAILED;
      let output;
      try {
        output = JSON.parse(answer);
      } catch {
        return INVALID;
      }
      return { answer: { output, ...(usage && { usage: { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) } }) } };
    },
  });
}

if (import.meta.main) await main(run);
