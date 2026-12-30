// G6: prints the licence name, source and licence texts of every package installed under <root>/node_modules/.pnpm.
// Run at image build. Usage: node third-party-notices.mjs [root]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? '/app';
const store = join(root, 'node_modules/.pnpm');
const found = new Map();
const add = (directory) => {
  const manifest = join(directory, 'package.json');
  if (!existsSync(manifest)) return;
  const { name, version, license, licenses, repository, homepage } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (!name || name.startsWith('@osp/')) return;
  const texts = readdirSync(directory)
    .filter((file) => /^(licen[cs]e|copying|notice|third.?party)/i.test(file) && statSync(join(directory, file)).isFile())
    .sort()
    .map((file) => readFileSync(join(directory, file), 'utf8').trim());
  const licence = license?.type ?? license ?? licenses?.map((entry) => entry.type).join(' OR ') ?? 'none';
  const source = repository?.url ?? (typeof repository === 'string' ? repository : null) ?? homepage ?? `https://www.npmjs.com/package/${name}/v/${version}`;
  found.set(`${name}@${version}`, `${name}@${version} (${licence})\nSource: ${source}\n${texts.length ? texts.join('\n\n') : 'The package ships no licence file.'}`);
};
for (const entry of readdirSync(store)) {
  const modules = join(store, entry, 'node_modules');
  if (!existsSync(modules)) continue;
  for (const item of readdirSync(modules, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    if (!item.name.startsWith('@')) add(join(modules, item.name));
    else for (const scoped of readdirSync(join(modules, item.name), { withFileTypes: true })) if (scoped.isDirectory()) add(join(modules, item.name, scoped.name));
  }
}
console.log('Third-party software in this image. Node.js and Debian packages keep their own texts under /usr/local and /usr/share/doc.\n');
console.log([...found.keys()].sort().map((id) => found.get(id)).join(`\n\n${'-'.repeat(72)}\n\n`));
