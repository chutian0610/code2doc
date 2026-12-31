import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { allSymbols, saveCache, scan } from '../../src/cache.js';
import { defaultConfig, saveConfig } from '../../src/config.js';
import { saveManifest } from '../../src/manifest.js';
import { runRefresh } from '../../src/commands/refresh.js';
import type { Manifest, PageEntry } from '../../src/manifest.js';
import type { SymbolRecord } from '../../src/extractor/types.js';

vi.mock('../../src/commands/common.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/commands/common.js')>();
  return { ...actual, requireFreshBuild: vi.fn() };
});

const GREET = `export function greet(name: string): string {
  return 'hello ' + name;
}
`;

interface Fixture {
  root: string;
  symbol: SymbolRecord;
}

function anchorFor(symbol: SymbolRecord): string {
  const { signature, body } = symbol.fingerprint;
  return `[greet](../${symbol.file} "c2d:${symbol.file}#${symbol.name}:${signature}.${body}")`;
}

async function setup(pages: PageEntry[] = [{ path: 'module.md', type: 'reference' }]): Promise<Fixture> {
  const root = mkdtempSync(path.join(tmpdir(), 'code2doc-refresh-unit-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'greet.ts'), GREET, 'utf8');

  const config = defaultConfig();
  config.include = ['src/*.ts'];
  saveConfig(root, config);
  saveManifest(root, config.docRoot, { pages } satisfies Manifest);
  const cache = await scan(root, config);
  saveCache(root, cache);
  const symbol = allSymbols(cache).find((candidate) => candidate.name === 'greet')!;

  if (pages.some((page) => page.path === 'module.md')) {
    writeFileSync(
      path.join(root, config.docRoot, 'module.md'),
      `# claim\n\n- ${anchorFor(symbol)} does its thing.\n`,
      'utf8',
    );
  }
  return { root, symbol };
}

function captureConsole(): { logs: string[]; errors: string[] } {
  const logs: string[] = [];
  const errors: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line) => logs.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line) => errors.push(String(line)));
  return { logs, errors };
}

describe('runRefresh source contract', () => {
  afterEach(() => vi.restoreAllMocks());

  it('re-signs reviewed Drift, preserves the claim, and reports a no-op on retry', async () => {
    const { root, symbol } = await setup();
    writeFileSync(path.join(root, symbol.file), GREET.replace("'hello '", "'hi '"), 'utf8');
    const { logs, errors } = captureConsole();

    expect(await runRefresh(root, [])).toBe(0);
    expect(logs).toEqual(['module.md: 1 anchor(s) refreshed']);
    expect(errors).toEqual([]);
    const page = readFileSync(path.join(root, 'code2doc', 'module.md'), 'utf8');
    expect(page).toContain('does its thing.');
    expect(page).not.toContain(anchorFor(symbol));

    logs.length = 0;
    expect(await runRefresh(root, [])).toBe(0);
    expect(logs).toEqual(['all anchors already current']);
  });

  it('returns JSON with refreshed drift and unresolved shapes while leaving broken anchors untouched', async () => {
    const { root, symbol } = await setup([
      { path: 'module.md', type: 'reference' },
      { path: 'ghost.md', type: 'reference' },
    ]);
    writeFileSync(path.join(root, symbol.file), GREET.replace("'hello '", "'hi '"), 'utf8');
    const pageFile = path.join(root, 'code2doc', 'module.md');
    const valid = anchorFor(symbol);
    const mismatched = valid.replace('../src/greet.ts', '../src/other.ts');
    const malformed = valid.replace('c2d:src/greet.ts#greet:', 'c2d:src/greet.ts#greet:not-a-fingerprint');
    writeFileSync(pageFile, `${valid}\n${mismatched}\n${malformed}\n`, 'utf8');
    const { logs, errors } = captureConsole();

    expect(await runRefresh(root, ['--json'])).toBe(2);
    expect(errors).toEqual([]);
    const report = JSON.parse(logs[0]) as {
      refreshed: unknown[];
      unresolved: { page: string; reason: string }[];
    };
    expect(report.refreshed).toHaveLength(1);
    expect(report.unresolved).toContainEqual({ page: 'ghost.md', line: 0, reason: 'page file missing' });
    expect(report.unresolved.some((entry) => entry.reason === 'anchor target mismatch')).toBe(true);
    expect(report.unresolved.some((entry) => entry.reason === 'invalid anchor title')).toBe(true);
    const lines = readFileSync(pageFile, 'utf8').split('\n');
    expect(lines[0]).not.toBe(valid);
    expect(lines.slice(1)).toEqual([mismatched, malformed, '']);
  });

  it('keeps vanished symbols unresolved and names them in human output', async () => {
    const { root, symbol } = await setup();
    writeFileSync(path.join(root, symbol.file), 'const leftover = 1;\n', 'utf8');
    const { logs, errors } = captureConsole();

    expect(await runRefresh(root, [])).toBe(2);
    expect(logs).toEqual([]);
    expect(errors).toEqual([
      'module.md:3 src/greet.ts#greet — symbol gone',
      '1 anchor(s) unresolved — rewrite those claims by hand',
    ]);
  });

  it('rejects an unknown flag before touching anything', async () => {
    const { root } = await setup();
    await expect(runRefresh(root, ['--dry-run'])).rejects.toThrow(/unknown flag "--dry-run"/);
  });
});
