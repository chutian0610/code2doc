import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkAnchorLink, parseAnchors } from '../anchors.js';
import { symbolId } from '../extractor/types.js';
import { emptyManifest, loadManifest, validateManifest } from '../manifest.js';
import type { PageEntry } from '../manifest.js';
import { toPosix } from '../paths.js';
import { currentCache, requireFreshBuild, requireKnownFlags } from './common.js';

export interface RefreshEntry {
  /** Path relative to docRoot, as declared in the manifest. */
  page: string;
  /** 1-based line of the anchor within the page (0: the page itself). */
  line: number;
  /** `file#name` of the anchored symbol. */
  symbol: string;
}

export interface UnresolvedEntry {
  /** Path relative to docRoot, as declared in the manifest. */
  page: string;
  /** 1-based line of the anchor within the page (0: the page itself). */
  line: number;
  /** `file#name` of the anchored symbol; absent when the page itself is the problem. */
  symbol?: string;
  /** Link URL when the title or source path is invalid. */
  target?: string;
  /** Why refresh refused: the claim needs a rewrite, not a new fingerprint. */
  reason: string;
}

export interface RefreshReport {
  refreshed: RefreshEntry[];
  unresolved: UnresolvedEntry[];
}

/** Human line for an entry: `page:line`, or bare page for page-level findings. */
function where(entry: RefreshEntry | UnresolvedEntry): string {
  return entry.line > 0 ? `${entry.page}:${entry.line}` : entry.page;
}

/**
 * Re-sign every manifest-declared anchor whose claim was reviewed and still
 * holds — Drift only (ADR-0007): a signature change or a vanished symbol is
 * reported unresolved and left as written, because Broken is resolved by
 * rewriting the claim, never by refreshing over it. Reviewed drift on the
 * same page still re-signs; the unresolved anchors fail the run regardless.
 */
export async function runRefresh(root: string, args: string[]): Promise<number> {
  requireKnownFlags(args, [], ['--json']);
  requireFreshBuild();
  const json = args.includes('--json');
  const { config, cache } = await currentCache(root);

  const manifest = validateManifest(loadManifest(root, config.docRoot) ?? emptyManifest());
  const refreshed: RefreshEntry[] = [];
  const unresolved: UnresolvedEntry[] = [];

  for (const entry of manifest.pages as PageEntry[]) {
    const abs = path.join(root, config.docRoot, entry.path);
    let markdown: string;
    try {
      markdown = readFileSync(abs, 'utf8');
    } catch {
      unresolved.push({ page: entry.path, line: 0, reason: 'page file missing' });
      continue;
    }
    const pageFile = toPosix(path.relative(root, abs));
    const pieces: string[] = [];
    let offset = 0;
    for (const anchor of parseAnchors(markdown)) {
      const { payload } = anchor;
      const ref = { page: entry.path, line: anchor.line };
      const check = checkAnchorLink(anchor, cache, pageFile);
      if (check.state === 'broken') {
        unresolved.push({
          ...ref,
          symbol: payload && symbolId(payload.file, payload.name),
          target: !payload || check.reason === 'anchor target mismatch' ? anchor.target : undefined,
          reason: check.reason,
        });
        continue;
      }
      if (check.state !== 'drift' || !payload) continue;
      const { file, name } = payload;
      const symbol = cache.files[file].symbols.find((s) => s.name === name)!;
      const { signature, body } = symbol.fingerprint;
      const id = symbolId(file, name);
      pieces.push(markdown.slice(offset, anchor.titleOffset), `c2d:${id}:${signature}.${body}`);
      offset = anchor.titleOffset + anchor.title.length;
      refreshed.push({ ...ref, symbol: id });
    }
    if (pieces.length > 0) {
      pieces.push(markdown.slice(offset));
      writeFileSync(abs, pieces.join(''), 'utf8');
    }
  }

  if (json) {
    console.log(JSON.stringify({ refreshed, unresolved } satisfies RefreshReport, null, 2));
  } else {
    const perPage = new Map<string, number>();
    for (const r of refreshed) perPage.set(r.page, (perPage.get(r.page) ?? 0) + 1);
    for (const [page, n] of perPage) console.log(`${page}: ${n} anchor(s) refreshed`);
    if (refreshed.length === 0 && unresolved.length === 0) console.log('all anchors already current');
    for (const u of unresolved) {
      const label = u.target ?? u.symbol;
      const head = label ? `${where(u)} ${label}` : where(u);
      console.error(`${head} — ${u.reason}`);
    }
    if (unresolved.length > 0) {
      console.error(`${unresolved.length} anchor(s) unresolved — rewrite those claims by hand`);
    }
  }
  return unresolved.length > 0 ? 2 : 0;
}
