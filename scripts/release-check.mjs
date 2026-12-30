// The release step for images (gates G6 and G3): builds both images for this machine's architecture, checks their
// contents and records what was built. Publishes nothing. Usage: node scripts/release-check.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const docker = (args, options = {}) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim();
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';

const images = {};
for (const [target, name] of [['runtime', 'open-sales-platform'], ['migrate', 'open-sales-platform-migrate']]) {
  const tag = `${name}:${version}`;
  docker(['build', '--target', target, '--label', `org.opencontainers.image.version=${version}`, '--label', `org.opencontainers.image.revision=${commit}`, '--tag', tag, '.']);
  // A failing check ends the run.
  console.log(docker(['run', '--rm', '--network', 'none', '--volume', `${process.cwd()}/scripts:/app/scripts:ro`, tag, 'node', 'scripts/check-image.mjs', target]));
  const [image] = JSON.parse(docker(['image', 'inspect', tag]));
  images[target] = { tag, id: image.Id, os: image.Os, architecture: image.Architecture, bytes: image.Size };
}
mkdirSync('release', { recursive: true });
writeFileSync('release/THIRD-PARTY-NOTICES.txt', docker(['run', '--rm', '--network', 'none', images.runtime.tag, 'cat', '/app/THIRD-PARTY-NOTICES.txt']));
writeFileSync('release/manifest.json', `${JSON.stringify({ version, commit, dirty, builtAt: new Date().toISOString(), images }, null, 2)}\n`);
console.log(`release/manifest.json written for ${version} (${images.runtime.architecture})${dirty ? '; the working tree has uncommitted changes' : ''}. Nothing was pushed.`);
