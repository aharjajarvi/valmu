// `npm run licences`: fails (exit 1) when an installed package has a licence outside the approved list.
// `--json <file>` also writes the result as JSON (used by `npm run check`).
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APPROVED_LICENCES, checkLicences } from './licences.ts';

const root = resolve(import.meta.dirname, '..');
const report = checkLicences(root);
const jsonIndex = process.argv.indexOf('--json');
const jsonFile = jsonIndex >= 0 ? process.argv[jsonIndex + 1] : undefined;
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(report, null, 2));

for (const v of report.violations) {
  console.error(`licence: ${v.name}@${v.version}: ${v.reason} (${v.path})`);
}
if (report.checked.length === 0) {
  console.error('licence: no installed packages found; run npm install');
  process.exit(1);
}
console.log(
  `licence: ${report.checked.length} packages checked, ${report.violations.length} not approved ` +
    `(approved: ${APPROVED_LICENCES.join(', ')})`,
);
process.exit(report.violations.length === 0 ? 0 : 1);
