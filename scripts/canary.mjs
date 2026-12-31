#!/usr/bin/env node

// Alarm-must-ring canary (ADR-0009). Every scenario mutates a fixture and
// pins each command's exit tier. If an alarm stays silent or rings at the
// wrong severity, the canary fails — a semantic regression may pass every
// fixture-based unit test while the operator sees the wrong signal.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(repoRoot, 'test/fixtures/sample-docs');
const CLI = path.resolve(process.argv[2] ?? path.join(repoRoot, 'dist/cli.js'));

function run(args, cwd) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.status ?? 1, stderr: result.stderr ?? '', stdout: result.stdout ?? '' };
}

function copyProject(parent, name) {
  const dir = path.join(parent, name);
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

function replaceInFile(file, before, after) {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(before)) {
    throw new Error(`canary fixture changed: expected text not found in ${path.relative(repoRoot, file)}`);
  }
  writeFileSync(file, text.replace(before, after), 'utf8');
}

const greetFile = ['src', 'greet.ts'];
const modulePage = ['code2doc', 'modules', 'greet.md'];
const filePath = (dir, parts) => path.join(dir, ...parts);
const GREET_FUNCTION = `export function greet(name: string): string {
  return 'hello ' + name;
}`;

const scenarios = [
  {
    name: 'body edit drifts',
    args: [['status']],
    expected: [1],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), "return 'hello ' + name;", "return 'hello-' + name;");
    },
  },
  {
    name: 'ASI return split drifts',
    args: [['status']],
    expected: [1],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), "return 'hello ' + name;", "return\n  'hello ' + name;");
    },
  },
  {
    name: 'literal whitespace drifts (#48)',
    args: [['status']],
    expected: [1],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), "return 'hello ' + name;", "return 'hello  ' + name;");
    },
  },
  {
    name: 'signature edit breaks',
    args: [['status']],
    expected: [2],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), 'greet(name: string)', 'greet(id: string)');
    },
  },
  {
    name: 'symbol deletion breaks',
    args: [['status']],
    expected: [2],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), GREET_FUNCTION, 'export const greetGone = true;');
    },
  },
  {
    name: 'callee edit ripples the caller',
    args: [['status']],
    expected: [1],
    mutate(dir) {
      replaceInFile(
        filePath(dir, ['src', 'helper.ts']),
        'function helper(): void {\n  // internal helper, not exported\n}',
        'function helper(): void {\n  return;\n}',
      );
    },
  },
  {
    name: 'callee edit ripples both retries without advancing the baseline (#49)',
    args: [['status'], ['status']],
    expected: [1, 1],
    mutate(dir) {
      replaceInFile(
        filePath(dir, ['src', 'helper.ts']),
        'function helper(): void {\n  // internal helper, not exported\n}',
        'function helper(): void {\n  return;\n}',
      );
    },
  },
  {
    name: 'status never advances its own baseline (#49)',
    args: [['status'], ['status']],
    expected: [1, 1],
    mutate(dir) {
      replaceInFile(filePath(dir, greetFile), "return 'hello ' + name;", "return 'hello-' + name;");
    },
  },
  {
    name: 'drift survives a broken page under --fail-on drift (#46)',
    args: [['status', '--fail-on', 'drift']],
    expected: [1],
    mutate(dir) {
      // Only one page may drift. In every other page's presence the v0.6.0
      // page-counted summary would ring for an unrelated drift instead of
      // exposing the drift hidden under this page's broken state.
      writeFileSync(
        filePath(dir, ['code2doc', 'manifest.json']),
        '{\n  "pages": [\n    { "path": "modules/greet.md", "type": "module", "module": "src" }\n  ]\n}\n',
        'utf8',
      );
      replaceInFile(filePath(dir, greetFile), "return 'hello ' + name;", "return 'hello-' + name;");
      replaceInFile(
        filePath(dir, modulePage),
        '[Greeter](../../src/greet.ts "c2d:src/greet.ts#Greeter:ff8c388155116962.2b325a5ae3fe9d5d")',
        '[Greeter]',
      );
    },
  },
  {
    name: 'missing manifest fails closed (#47)',
    args: [['status']],
    expected: [3],
    mutate(dir) {
      rmSync(filePath(dir, ['code2doc', 'manifest.json']));
    },
  },
  {
    name: 'malformed anchor title breaks',
    args: [['status']],
    expected: [2],
    mutate(dir) {
      replaceInFile(
        filePath(dir, modulePage),
        'c2d:src/greet.ts#greet:d8d678d808e29df0.25b7ccd4135016b4',
        'c2d:src/greet.ts#greet:not-a-fingerprint',
      );
    },
  },
  {
    name: 'anchor URL mismatch breaks',
    args: [['status']],
    expected: [2],
    mutate(dir) {
      replaceInFile(filePath(dir, modulePage), '../../src/greet.ts', '../../src/not-greet.ts');
    },
  },
  {
    name: 'missing doc-link target breaks',
    args: [['status']],
    expected: [2],
    mutate(dir) {
      replaceInFile(filePath(dir, modulePage), '[overview](../overview.md)', '[overview](../does-not-exist.md)');
    },
  },
  {
    name: 'empty report is gateable as unchecked (#50)',
    args: [['status', '--fail-on', 'unchecked']],
    expected: [2],
    mutate(dir) {
      writeFileSync(filePath(dir, ['code2doc', 'manifest.json']), '{\n  "pages": []\n}\n', 'utf8');
    },
  },
];

const work = mkdtempSync(path.join(tmpdir(), 'code2doc-canary-'));
let failed = 0;
let errored = false;

try {
  for (const scenario of scenarios) {
    const dir = copyProject(work, scenario.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
    const init = run(['init'], dir);
    if (init.code !== 0) {
      throw new Error(
        `canary setup failed: init exited ${init.code} for ${scenario.name}\n${init.stderr || init.stdout}`,
      );
    }
    if (run(['status', '--json'], dir).code !== 0) {
      throw new Error(`canary setup failed: fixture is not green for ${scenario.name}`);
    }

    scenario.mutate(dir);
    const codes = scenario.args.map((args) => run(args, dir).code);
    const matches = codes.every((code, index) => code === scenario.expected[index]);
    if (codes.length === scenario.expected.length && matches) {
      console.log(`OK ${scenario.name}: exit ${codes.join(', then ')}`);
    } else {
      failed += 1;
      console.error(
        `FAIL ${scenario.name}: expected exit ${scenario.expected.join(', then ')}; got ${codes.join(', then ')}`,
      );
    }
  }
} catch (error) {
  errored = true;
  console.error(error instanceof Error ? error.message : error);
  console.error(`Canary worktree kept for inspection: ${work}`);
  process.exitCode = 1;
} finally {
  if (failed === 0 && !errored) rmSync(work, { recursive: true, force: true });
}

if (failed > 0) {
  console.error(`Canary failed: ${failed} alarm did not ring.`);
  process.exitCode = 1;
} else if (!errored) {
  console.log(`Canary passed: ${scenarios.length} semantic mutations all rang.`);
}
