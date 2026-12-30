import { execFileSync } from 'node:child_process';
import { compatibleLicences } from './licence-policy.mjs';

const report = JSON.parse(execFileSync('pnpm', ['-r', 'licenses', 'list', '--json'], { encoding: 'utf8' }));
const failures = [];
let total = 0;
for (const [licence, packages] of Object.entries(report)) {
  for (const { name } of packages) {
    total += 1;
    if (!compatibleLicences.has(licence)) failures.push(`${name}: ${licence}`);
  }
}
if (failures.length) {
  console.error(`Unreviewed licences:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`Checked ${total} packages (installed platform only).`);
