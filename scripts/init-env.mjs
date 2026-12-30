// Writes .env with random secrets. Never overwrites an existing file.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { credentialKeyLines } from './credential-keys.mjs';

const secret = () => randomBytes(32).toString('hex');
const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const keys = credentialKeyLines();
const filled = template
  .replace(/^([A-Z_]+)=change-me$/gm, (_line, name) => `${name}=${secret()}`)
  .replace(/^(CREDENTIALS_(?:PUBLIC|PRIVATE)_KEY)=$/gm, (_line, name) => `${name}=${keys[name]}`);
try {
  writeFileSync(new URL('../.env', import.meta.url), filled, { flag: 'wx', mode: 0o600 });
  console.log('.env written with generated secrets.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('.env already exists; left unchanged.');
  process.exitCode = 1;
}
