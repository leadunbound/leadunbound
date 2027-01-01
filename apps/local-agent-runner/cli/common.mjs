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

export const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every line a CLI prints in its JSON mode is an object that says what it is. */
function judge(line, read) {
  try {
    const event = JSON.parse(line);
    return isObject(event) && typeof event.type === 'string' ? read(event) : FAILED;
  } catch {
    return FAILED;
  }
}

/**
 * Runs the CLI and hands each event it prints to `read`. An outcome from `read` kills the CLI at once; otherwise `end`
 * decides, from the exit code. A line that is not an event, or one `read` cannot take in, fails the run, wherever it
 * stands. Blank lines are skipped and standard error is discarded.
 */
export function drive(command, args, { input, env = process.env, cwd, read, end }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let stopped;
    const lines = createInterface({ input: child.stdout });
    // A last line without a newline is delivered only when the reader closes.
    const readAll = new Promise((done) => lines.once('close', done));
    lines.on('line', (line) => {
      if (stopped || !line.trim()) return;
      stopped = judge(line, read);
      if (stopped) child.kill('SIGKILL');
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', () => resolve(FAILED));
    child.on('close', (code) => void readAll.then(() => resolve(stopped ?? end(code))));
  });
}

export async function main(run) {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const outcome = await run(JSON.parse(text));
  if (outcome.failed) process.exit(1);
  process.stdout.write(JSON.stringify(outcome.answer));
}
