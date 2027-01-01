/**
 * What both CLI wrappers share. A wrapper reads one job on standard input, runs one official CLI and prints the one
 * answer the runner accepts. Anything it does not expect from the CLI ends the run: it fails closed.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** A model name goes on a command line, so it may not look like an option. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export const AUTH_EXPIRED = Object.freeze({ answer: { error: 'auth_expired' } });
export const FAILED = Object.freeze({ failed: true });
/** Not an answer the runner accepts, so it records `invalid_response`. */
export const INVALID = Object.freeze({ answer: {} });

export const isModel = (model) => typeof model === 'string' && MODEL.test(model);

export const count = (...values) => values.reduce((sum, value) => sum + (Number.isInteger(value) && value > 0 ? value : 0), 0);

/**
 * Runs the CLI and hands each JSON line it prints to `read`. An outcome from `read` kills the CLI at once; otherwise
 * `end` decides, from the exit code. Lines that are not JSON are ignored, and standard error is discarded.
 */
export function drive(command, args, { input, env = process.env, cwd, read, end }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let stopped;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      if (stopped) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      stopped = read(event);
      if (stopped) child.kill('SIGKILL');
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', () => resolve(FAILED));
    child.on('close', (code) => resolve(stopped ?? end(code)));
  });
}

export async function main(run) {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const outcome = await run(JSON.parse(text));
  if (outcome.failed) process.exit(1);
  process.stdout.write(JSON.stringify(outcome.answer));
}
