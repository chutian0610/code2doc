import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { glob } from 'tinyglobby';
import { CACHE_FILE } from './config.js';
import type { Code2docConfig } from './config.js';
import { extractorForFile } from './extractor/registry.js';
import type { FileRefs, SymbolRecord } from './extractor/types.js';
import { noRefs } from './extractor/types.js';
import { toPosix } from './paths.js';

const CACHE_VERSION = 15;

/** Derived state: file hashes + extracted symbols + call refs. Rebuildable at any time. */
export interface CacheData {
  /**
   * Bumped whenever the extraction algorithm or the cached shape
   * changes: a cache from a different algorithm would silently poison
   * anchor verification (v3 added call refs; v4 retagged import
   * bindings, ADR-0004/0005; v5 extracts abstract classes and
   * prototype-colliding ref names, #21/#22; v6 claims CommonJS
   * requires, #25; v7 stops guessing member-call names, claiming
   * namespace-import member calls instead, #26; v8 hashes string
   * slices, not byte windows — byte offsets from web-tree-sitter are
   * string units and diverge on any multibyte character; v9 adds
   * Python call refs (#35) — earlier caches hold empty refs for .py
   * files and would silently keep them on unchanged hashes; v10
   * applies the Java receiver-type rule (#41) — earlier caches hold
   * member-call claims minted through JDK/library receiver names; v11
   * adds Rust extraction and its qualified-call refs — earlier caches
   * do not index `.rs` files at all; v12 preserves whitespace inside
   * literal nodes (#48); v13 includes Python block structure in body
   * fingerprints; v14 adds AST body structure so ASI-sensitive TS/JS
   * bodies cannot stay fresh after a semantic line break; v15 also covers
   * callable bodies inside signatures and TSX whitespace text nodes.
   */
  version: typeof CACHE_VERSION;
  files: Record<string, { hash: string; symbols: SymbolRecord[]; refs: FileRefs }>;
}

export function fileHash(content: string): string {
  return createHash('sha1').update(content).digest('hex');
}

/**
 * Parse every included file and build the symbol index. File-level
 * change detection (ADR-0002): a file whose content hash matches the
 * previous cache keeps its extracted symbols — only changed, added or
 * removed files are (re-)parsed.
 */
export async function scan(
  root: string,
  config: Code2docConfig,
  previous?: CacheData,
): Promise<CacheData> {
  const files = await glob(config.include, {
    cwd: root,
    ignore: config.exclude,
    dot: false,
  });
  const cache: CacheData = { version: CACHE_VERSION, files: {} };
  for (const raw of files.sort()) {
    const rel = toPosix(raw);
    const extractor = extractorForFile(rel);
    if (!extractor) continue;
    const code = readFileSync(path.join(root, rel), 'utf8');
    const hash = fileHash(code);
    const prev = previous?.files[rel];
    const reuse = prev && prev.hash === hash;
    let symbols: SymbolRecord[];
    let refs: FileRefs;
    try {
      symbols = reuse ? prev.symbols : await extractor.extract(code, rel);
      refs = reuse ? prev.refs : ((await extractor.extractRefs?.(code, rel)) ?? noRefs());
    } catch (err) {
      // loud, but named: the Operator must know which file to exclude or
      // report (#23) — never skip and continue (that would be silent staleness)
      throw new Error(`extraction failed for ${rel}: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }
    cache.files[rel] = { hash, symbols, refs };
  }
  return cache;
}

export function loadCache(root: string): CacheData | undefined {
  const file = path.join(root, CACHE_FILE);
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as CacheData;
  if (parsed.version !== CACHE_VERSION) return undefined; // foreign algorithm: rebuild
  return parsed;
}

/** Load an explicit reusable Ripple baseline; a report must never silently ignore a missing one. */
export function loadCacheFile(file: string): CacheData {
  if (!existsSync(file)) throw new Error(`baseline cache is missing: ${file}`);
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as CacheData;
  if (parsed.version !== CACHE_VERSION) {
    throw new Error(`baseline cache has unsupported version ${parsed.version}: ${file}`);
  }
  return parsed;
}

export function saveCache(root: string, cache: CacheData): void {
  const file = path.join(root, CACHE_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cache), 'utf8');
}

/** All symbols across files. */
export function allSymbols(cache: CacheData): SymbolRecord[] {
  return Object.values(cache.files).flatMap((f) => f.symbols);
}
