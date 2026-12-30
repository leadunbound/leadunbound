import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compatibleLicences } from './licence-policy.mjs';

const forbidden = {
  migrate: ['elkjs'],
  runtime: ['elkjs', 'prisma', '@prisma/studio-core', 'typescript', 'vitest', '@playwright/test', 'eslint', 'tailwindcss'],
};
const engineering = ['.agents', '.claude', '.github', 'AGENTS.md', 'CLAUDE.md', 'CHANGELOG.md', 'docs', 'prompts'];
const privatePath = /\/Users\//;
const [target, root = '/app'] = process.argv.slice(2);
if (!Object.hasOwn(forbidden, target)) {
  console.error('usage: check-image.mjs <runtime|migrate> [root]');
  process.exit(2);
}

const packages = new Map();
const add = (directory) => {
  const manifest = join(directory, 'package.json');
  if (!existsSync(manifest)) return;
  const { name, version, license, licenses } = JSON.parse(readFileSync(manifest, 'utf8'));
  const licence = license?.type ?? license ?? licenses?.map((entry) => entry.type).join(' OR ') ?? 'none';
  packages.set(`${name}@${version}`, { name, licence });
};
const store = join(root, 'node_modules/.pnpm');
for (const entry of readdirSync(store)) {
  const modules = join(store, entry, 'node_modules');
  if (!existsSync(modules)) continue;
  for (const item of readdirSync(modules, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    if (!item.name.startsWith('@')) add(join(modules, item.name));
    else for (const scoped of readdirSync(join(modules, item.name), { withFileTypes: true })) if (scoped.isDirectory()) add(join(modules, item.name, scoped.name));
  }
}

const manifests = ['.', ...['apps', 'packages'].flatMap((group) => (existsSync(join(root, group)) ? readdirSync(join(root, group)).map((name) => join(group, name)) : []))]
  .map((directory) => join(root, directory, 'package.json'))
  .filter((path) => existsSync(path))
  .map((path) => JSON.parse(readFileSync(path, 'utf8')));
const production = new Set(manifests.flatMap((manifest) => Object.keys(manifest.dependencies ?? {})));
const developmentOnly = new Set(manifests.flatMap((manifest) => Object.keys(manifest.devDependencies ?? {})).filter((name) => !production.has(name) && !name.startsWith('@types/')));

const failures = [];
for (const [id, { name, licence }] of packages) {
  if (forbidden[target].includes(name)) failures.push(`forbidden package: ${id}`);
  else if (target === 'runtime' && developmentOnly.has(name)) failures.push(`development dependency: ${id}`);
  if (!compatibleLicences.has(licence)) failures.push(`unreviewed licence: ${id} ${licence}`);
}
if (packages.size === 0) failures.push('no packages found');
if (process.getuid?.() === 0) failures.push('image runs as root');
if (existsSync(join(root, '.env'))) failures.push('.env is present');
for (const name of engineering) if (existsSync(join(root, name))) failures.push(`engineering metadata: ${name}`);
const scan = (directory) => {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (item.name === 'node_modules') continue;
    const path = join(directory, item.name);
    if (item.isDirectory()) scan(path);
    else if (item.isFile() && item.name !== 'check-image.mjs' && privatePath.test(readFileSync(path, 'latin1'))) failures.push(`private tooling reference: ${path.slice(root.length + 1)}`);
  }
};
scan(root);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`${target}: ${packages.size} packages checked, non-root, no forbidden package.`);
