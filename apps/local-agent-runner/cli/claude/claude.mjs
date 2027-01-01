/**
 * The Claude Code CLI, unmodified, with no tool. It signs in by whatever the CLI itself supports: this wrapper reads
 * no credential and removes no sign-in method.
 */
import { AUTH_EXPIRED, FAILED, INVALID, count, drive, isModel, isObject, main } from '../common.mjs';

const BIN = '/opt/cli/node_modules/.bin/claude';
/** The CLI's own means of returning structured output. Nothing else may be offered or asked for. */
const ALLOWED_TOOL = 'StructuredOutput';

/** The CLI refuses a schema that names its draft. The server checks every answer against the whole schema again. */
const schema = (outputSchema) => JSON.stringify(outputSchema, (key, value) => (key === '$schema' ? undefined : value));

export const claudeArgs = (job) => [
  '--print', '--output-format', 'stream-json', '--verbose',
  '--model', job.model, '--system-prompt', job.instructions, '--json-schema', schema(job.outputSchema),
  '--tools', '', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
  '--permission-prompts', 'none', '--setting-sources', '',
];

/** The container's own filesystem is read-only, and only its vendor is reachable. */
export const claudeEnv = (env) => ({
  ...env,
  CLAUDE_CODE_TMPDIR: '/work',
  TMPDIR: '/work',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_AUTOUPDATER: '1',
  // A task is not repeated on its own: the operator's quota may already be used.
  CLAUDE_CODE_MAX_RETRIES: '0',
});

const signedOut = (text) => /not logged in|please run \/login|authentication_failed/i.test(String(text));

export function run(job, { bin = BIN, env = process.env, cwd = '/work' } = {}) {
  if (!isModel(job.model)) return Promise.resolve(FAILED);
  let started = false;
  let result;
  return drive(bin, claudeArgs(job), {
    env: claudeEnv(env),
    cwd,
    input: JSON.stringify({ evidence: job.evidence }),
    read(event) {
      if (event.error === 'authentication_failed') return AUTH_EXPIRED;
      if (event.type === 'system' && event.subtype === 'init') {
        const closed = Array.isArray(event.tools) && event.tools.every((tool) => tool === ALLOWED_TOOL) && event.mcp_servers?.length === 0;
        if (!closed) return FAILED;
        started = true;
      }
      if (event.type === 'assistant') {
        const parts = event.message?.content;
        if (!Array.isArray(parts) || !parts.every((part) => isObject(part) && (part.type !== 'tool_use' || part.name === ALLOWED_TOOL))) return FAILED;
      }
      if (event.type === 'result') result = event;
      return undefined;
    },
    end(code) {
      if (result?.is_error && signedOut(result.result)) return AUTH_EXPIRED;
      // Without its opening report, what the CLI had to hand was never checked.
      if (code !== 0 || !started || !result || result.is_error) return FAILED;
      if (result.structured_output === undefined) return INVALID;
      const used = result.usage;
      const usage = used && { inputTokens: count(used.input_tokens, used.cache_creation_input_tokens, used.cache_read_input_tokens), outputTokens: count(used.output_tokens) };
      return { answer: { output: result.structured_output, ...(usage && { usage }) } };
    },
  });
}

if (import.meta.main) await main(run);
