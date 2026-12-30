/**
 * Usage: node dist/main.js <config.json>. The first start needs OSP_RUNNER_PAIRING_CODE, made by an Owner or Admin;
 * afterwards the token file is used.
 */
import { loadConfig } from './config.js';
import { createRunner } from './runner.js';

const path = process.argv[2];
if (!path) {
  console.error('Usage: node dist/main.js <config.json>');
  process.exit(2);
}
const runner = createRunner(loadConfig(path));
if (!runner.paired()) {
  const code = process.env.OSP_RUNNER_PAIRING_CODE;
  if (!code) {
    console.error('Not paired yet: set OSP_RUNNER_PAIRING_CODE to a code from the workspace');
    process.exit(2);
  }
  await runner.pair(code);
  console.log('Paired. An Owner or Admin must enable the adapter before it is given work.');
}
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
await runner.serve(stop.signal);
