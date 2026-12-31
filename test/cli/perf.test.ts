import { describe, it, expect, beforeAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { anchorLink, buildCli, declarePages, run, writePage } from './helpers.js';
import type { Sym } from './helpers.js';

/**
 * Performance acceptance (T7): `status` on a ~10k-symbol repo completes
 * within seconds, measured at the CLI seam. The fixture is synthetic —
 * generated here, never committed — and deliberately worst-case for the
 * timed path: every public symbol of every module is anchored, so anchor
 * verification runs at full scale alongside extraction.
 *
 * Measured baseline (Apple Silicon, this suite): warm status ~0.2s,
 * fresh-clone rebuild ~0.8s. The budget below holds ~12x headroom —
 * enough for slower CI machines, tight enough to catch O(n²) drift.
 */

/** Ship-blocking ceiling: "within seconds" for a mid-sized repo. */
const STATUS_BUDGET_MS = 10_000;

/** 6 TS modules × 10 files + 4 Java modules × 10 files, 100 symbols each. */
const TS_MODULES = 6;
const JAVA_MODULES = 4;
const FILES_PER_MODULE = 10;
/** 50 exported fn + 25 internal fn + 5 class + 10 interface + 10 const. */
const TS_SYMBOLS_PER_FILE = 100;
/** 1 class + 66 public methods + 33 private methods. */
const JAVA_SYMBOLS_PER_FILE = 100;
const TOTAL_SYMBOLS =
  TS_MODULES * FILES_PER_MODULE * TS_SYMBOLS_PER_FILE +
  JAVA_MODULES * FILES_PER_MODULE * JAVA_SYMBOLS_PER_FILE; // == 10_000

function pad(n: number, width = 3): string {
  return String(n).padStart(width, '0');
}

/** The shared base's (file 0, k 1) return line — the timed closure edit rewrites exactly this. */
const BASE_RETURN = '  return r0 - 1;';

function tsSource(file: number): string {
  const lines = [`// synthetic module file ${file}`];
  // every file calls m0/mod0's pub001_0 — the shared base for closure fan-out
  if (file !== 0) lines.push("import { pub001_0 } from '../m0/mod0';", '');
  for (let k = 1; k <= 50; k++) {
    const isBase = file === 0 && k === 1; // calls everything else, never itself
    lines.push(
      `export function pub${pad(k)}_${file}(a: number, b: string): number {`,
      `  const r${file} = a * ${k} + b.length;`,
      `  helper${pad((k - 1) % 25 + 1)}_${file}(r${file});`,
      ...(isBase ? [] : ['  pub001_0(a, b);']),
      k === 1 && file === 0 ? BASE_RETURN : `  return r${file} - ${k};`,
      `}`,
      '',
    );
  }
  for (let k = 1; k <= 25; k++) {
    lines.push(
      `function helper${pad(k)}_${file}(x: number): number {`,
      `  return x + ${k};`,
      `}`,
      '',
    );
  }
  for (let k = 1; k <= 5; k++) {
    lines.push(
      `export class Shape${k}_${file} {`,
      `  area(): number { return ${k}; }`,
      `}`,
      '',
    );
  }
  for (let k = 1; k <= 10; k++) {
    lines.push(
      `export interface Iface${pad(k, 2)}_${file} {`,
      `  id: number;`,
      `  label${k}: string;`,
      `}`,
      '',
    );
  }
  for (let k = 1; k <= 10; k++) {
    lines.push(`export const limit${pad(k, 2)}_${file} = ${k} * ${file};`);
  }
  return `${lines.join('\n')}\n`;
}

function javaSource(cls: string): string {
  const lines = [
    'package synthetic;',
    '',
    `// synthetic java file ${cls}`,
    '',
    `public class ${cls} {`,
  ];
  for (let k = 1; k <= 66; k++) {
    lines.push(
      `  public int pub${pad(k)}(int a, int b) {`,
      `    int r = a * ${k} + b;`,
      `    int h = helper1(a);`,
      ...(k === 1 ? [] : ['    pub1(a, b);']),
      `    return r - ${k} + h;`,
      `  }`,
      '',
    );
  }
  for (let k = 1; k <= 33; k++) {
    lines.push(
      `  private int helper${pad(k)}(int x) {`,
      `    return x + ${k};`,
      `  }`,
      '',
    );
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

function generateFixture(root: string): void {
  for (let m = 0; m < TS_MODULES; m++) {
    const dir = path.join(root, 'src', `m${m}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < FILES_PER_MODULE; f++) {
      writeFileSync(path.join(dir, `mod${f}.ts`), tsSource(f));
    }
  }
  for (let m = 0; m < JAVA_MODULES; m++) {
    const dir = path.join(root, 'src', `j${m}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < FILES_PER_MODULE; f++) {
      writeFileSync(path.join(dir, `Mod${f}.java`), javaSource(`Mod${f}`));
    }
  }
}

/** One module page anchoring every public symbol — the worst-case tree. */
function writeAnchoredDocs(dir: string, symbols: Sym[], modules: string[]): void {
  writePage(dir, 'overview.md', '# Overview\n\nSynthetic perf fixture.\n');
  const pages: unknown[] = [{ path: 'overview.md', type: 'overview' }];
  for (const module of modules) {
    // module dirs live under src/ (`src/m0`); the page name is the bare dir
    const page = `modules/${module.split('/').pop()}.md`;
    const anchored = symbols.filter((s) => s.file.startsWith(`${module}/`));
    writePage(
      dir,
      page,
      [`# Module ${module}`, '', ...anchored.map((s) => `- ${anchorLink(s, page)}`), ''].join('\n'),
    );
    pages.push({ path: page, type: 'module', module });
  }
  declarePages(dir, pages);
}

const MODULES = [
  ...Array.from({ length: TS_MODULES }, (_, m) => `src/m${m}`),
  ...Array.from({ length: JAVA_MODULES }, (_, m) => `src/j${m}`),
];

let dir: string;
let symbolCount: number;

/** Wall-clock ms of one CLI invocation (node startup included: the seam is the process). */
function timedRun(args: string[]): { code: number; stdout: string; ms: number } {
  const start = performance.now();
  const result = run(args, dir);
  return { ...result, ms: performance.now() - start };
}

function expectAllFresh(stdout: string): void {
  const report = JSON.parse(stdout);
  // the fixture's overview page carries no claims, so it reports unchecked (ADR-0009 §4)
  expect(report.summary).toEqual({ broken: 0, drift: 0, ripple: 0, missing: 0, unchecked: 1 });
}

describe('code2doc performance acceptance (T7)', () => {
  beforeAll(() => {
    buildCli();
    dir = path.join(tmpdir(), `code2doc-perf-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    generateFixture(dir);

    const init = run(['init'], dir);
    if (init.code !== 0) throw new Error(`init failed: ${init.stderr}`);
    const report = JSON.parse(init.stdout);
    symbolCount = report.publicCount + report.internalCount;
    writeAnchoredDocs(dir, report.symbols as Sym[], MODULES);
  }, 120_000);

  it('the synthetic fixture pins the ~10k-symbol scale', () => {
    // guards the fixture itself: a generator regression must not silently
    // shrink the benchmark below the acceptance scale
    expect(symbolCount).toBe(TOTAL_SYMBOLS);
  });

  it('status on the ~10k-symbol fixture verifies every anchor within seconds', () => {
    const { code, stdout, ms } = timedRun(['status', '--json']);
    expect(code).toBe(0);
    expectAllFresh(stdout);
    expect(ms).toBeLessThan(STATUS_BUDGET_MS);
  }, 60_000);

  it('a fresh clone (no cache) rebuilds transparently within the same budget', () => {
    // fresh clone = committed docs and code, no ignored .code2doc/
    rmSync(path.join(dir, '.code2doc'), { recursive: true, force: true });
    expect(existsSync(path.join(dir, '.code2doc'))).toBe(false);

    const { code, stdout, ms } = timedRun(['status', '--json']);
    expect(code).toBe(0);
    expectAllFresh(stdout);
    // no baseline on a first run: ripple-silent by construction, direct
    // signals unaffected — the whole tree is fresh, edges and all
    expect(ms).toBeLessThan(STATUS_BUDGET_MS);
    // the report rebuilt in memory; the snapshot lands only on --update-baseline
    expect(run(['status', '--json', '--update-baseline'], dir).code).toBe(0);
    expect(existsSync(path.join(dir, '.code2doc', 'cache.json'))).toBe(true);
  }, 60_000);

  it('a shared-base edit ripples thousands of anchors through the closure within the budget (V2-5)', () => {
    // re-green first: the fresh-clone rebuild above left a current cache
    expect(run(['status', '--json'], dir).code).toBe(0);

    // mod0's pub001_0 is the shared base every TS pub calls — editing
    // its body is the worst realistic closure: every caller ripples
    const base = path.join(dir, 'src', 'm0', 'mod0.ts');
    const src = readFileSync(base, 'utf8');
    expect(src).toContain(BASE_RETURN); // the generator and this edit share one source of truth
    writeFileSync(base, src.replace(BASE_RETURN, '  return r0 - 2;'), 'utf8');

    const { code, stdout, ms } = timedRun(['status', '--json']);
    expect(code).toBe(1); // review tier — the base's own anchor drifts too
    const report = JSON.parse(stdout);
    expect(report.summary.broken).toBe(0);
    expect(report.summary.ripple).toBeGreaterThan(0);
    // the fan-out actually reached the callers at scale, not a stub
    const rippleAnchors = report.pages.reduce(
      (n: number, p: { anchors: { state: string }[] }) =>
        n + p.anchors.filter((a) => a.state === 'ripple').length,
      0,
    );
    expect(rippleAnchors).toBeGreaterThan(1_000);
    expect(ms).toBeLessThan(STATUS_BUDGET_MS);
  }, 60_000);
});
