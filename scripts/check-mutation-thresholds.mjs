#!/usr/bin/env node

// Stryker's `thresholds.break` is global. This enforces the ADR-0009 gate
// per file, using the first audited run's scores as the regression floor.
// The score includes NoCoverage mutants: new untested code lowers the score.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const reportFile = path.resolve(process.argv[2] ?? 'reports/mutation/mutation.json');
const report = JSON.parse(readFileSync(reportFile, 'utf8'));

const minimumScores = {
  'src/commands/status.ts': 17,
  'src/anchors.ts': 47,
  'src/links.ts': 74,
  'src/manifest.ts': 71,
  'src/extractor/fingerprint.ts': 62,
  'src/extractor/ts.ts': 77,
  'src/commands/refresh.ts': 83,
};

const failures = [];
for (const file of Object.keys(report.files).sort()) {
  if (!Object.hasOwn(minimumScores, file)) {
    failures.push(`${file}: mutation report has no configured threshold`);
  }
}
for (const [file, minimum] of Object.entries(minimumScores)) {
  const mutants = report.files[file]?.mutants ?? [];
  if (mutants.length === 0) {
    failures.push(`${file}: no mutation report`);
    continue;
  }
  const detected = mutants.filter((mutant) => mutant.status === 'Killed' || mutant.status === 'Timeout').length;
  const score = (detected / mutants.length) * 100;
  const result = score >= minimum ? 'OK' : 'FAIL';
  console.log(`${result} ${file}: ${score.toFixed(2)}% (minimum ${minimum}%)`);
  if (score < minimum) failures.push(`${file}: mutation score ${score.toFixed(2)}% is below ${minimum}%`);
}

if (failures.length > 0) {
  console.error(`Mutation threshold check failed:\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
}
