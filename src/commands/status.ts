import { readFileSync } from 'node:fs';
import path from 'node:path';
import { anchorVerdict, checkAnchorLink, parseAnchors, renameCandidates, worse } from '../anchors.js';
import type { AnchorReason, AnchorState } from '../anchors.js';
import { allSymbols, loadCacheFile, saveCache } from '../cache.js';
import type { CacheData } from '../cache.js';
import { CACHE_DIR } from '../config.js';
import { checkDocLink, parseDocLinks } from '../links.js';
import type { LinkReason, LinkState } from '../links.js';
import { requireManifest } from '../manifest.js';
import type { PageEntry, PageType } from '../manifest.js';
import { dirOf, normalizeModuleDir, toPosix } from '../paths.js';
import { symbolId } from '../extractor/types.js';
import { buildBaseline } from '../ripple.js';
import type { Baseline, Ripple } from '../ripple.js';
import { currentCache, requireFreshBuild, requireKnownFlags, staleBuildNote } from './common.js';

/** A page's state is the worst state among its anchors ('fresh' == Accurate). */
export type PageState = AnchorState;

export interface AnchorReport {
  /** `file#name` of the anchored symbol, if the title names one. */
  symbol?: string;
  /** The link URL when the title or source path is invalid. */
  target?: string;
  state: AnchorState;
  reason: AnchorReason;
  /**
   * Stale callees under the anchor since the last status, with their
   * propagation paths. Empty unless the anchor itself is fresh — a
   * stale anchor is reported directly, not through its callees.
   */
  ripples: readonly Ripple[];
  /**
   * Advisory rename guesses (≤3) for a vanished symbol — pure advice,
   * never a state or an exit code. Empty for every other anchor.
   */
  candidates: string[];
  /**
   * Advisory for exactly one broken shape (ADR-0006): the written
   * fingerprint names a later overload; carries the payload to paste.
   * Absent for every other anchor.
   */
  note?: string;
  /** 1-based line of the anchor within the page. */
  line: number;
}

export interface LinkReport {
  /** Link target exactly as written in the page. */
  target: string;
  /** Resolved doc-tree-relative path. */
  resolved: string;
  state: LinkState;
  reason: LinkReason;
  /** 1-based line of the link within the page. */
  line: number;
}

export interface PageReport {
  /** Path relative to docRoot, as declared in the manifest. */
  path: string;
  type: PageType;
  state: PageState;
  anchors: AnchorReport[];
  links: LinkReport[];
  /** Module pages only: `file#name` of public exports with no anchor on this page. */
  missing: string[];
  /** Present when the page itself could not be checked, or when nothing on it could be. */
  note?: string;
}

export interface StatusReport {
  pages: PageReport[];
  /** Finding counts per class — every stale anchor, broken doc link, missing symbol and unchecked page, never pages. */
  summary: { broken: number; drift: number; ripple: number; missing: number; unchecked: number };
  /** How many checks ran (ADR-0009 §4): anchors and doc links verified, pages opened. */
  checks: { anchors: number; docLinks: number; pages: number };
  rippleBaseline: RippleBaselineReport;
  /**
   * Advisory when the running build predates its own sources — the report
   * may not describe the code it reads like. Pure advice, never a state or
   * an exit code; absent whenever the build is current or the check cannot
   * apply (the published package ships without src/).
   */
  note?: string;
}

/** Whether Ripple had something to diff against, and where that snapshot came from. */
export interface RippleBaselineReport {
  available: boolean;
  source: 'last snapshot' | 'explicit baseline' | 'none';
  /** Present only for `explicit baseline`; as given on the command line. */
  path?: string;
}

/** The class of one check result; `missing` is the coverage signal, `unchecked` the no-check signal. */
export type FindingClass = 'broken' | 'drift' | 'ripple' | 'missing' | 'unchecked';

/** One atomic check result. Page state, summary counts and the exit tier all derive from the flat list. */
export interface Finding {
  class: FindingClass;
  /** Path relative to docRoot, as declared in the manifest. */
  page: string;
  /** `file#name` for anchors and missing symbols, the link target for links, the page path for a structural failure. */
  subject: string;
  reason?: string;
  /** 1-based line within the page, when the finding lives on a line. */
  line?: number;
}

/** Worst state wins; the ladder itself is `worse`, defined once in anchors.ts. */
function worstState(states: PageState[]): PageState {
  return states.reduce(worse, 'fresh');
}

/**
 * Gate class → exit tier: Broken/Missing tier at 2, Drift/Ripple at 1 —
 * the historical ladder. One map is the single source for the class list,
 * the valid-values text and the tier comparison.
 */
const GATE_TIERS = { broken: 2, drift: 1, ripple: 1, missing: 2, unchecked: 2 } as const;
type GateClass = FindingClass;
const GATE_CLASSES = Object.keys(GATE_TIERS) as GateClass[];
/** `all` and the default gate keep the four historical classes; `unchecked` joins only when listed (ADR-0009 §4). */
const HISTORICAL_CLASSES: GateClass[] = ['broken', 'drift', 'ripple', 'missing'];
const UNCHECKED_PAGE_NOTE = 'no anchor or doc link on this page — nothing was checked';

/**
 * Parse `--fail-on <classes>` (comma-separated, space or `=` form; `all`
 * expands to the four historical classes, unioning explicit extras like
 * `unchecked`). Absent flag → the four historical classes: the default gate
 * is exactly the historical exit tier. A malformed flag is a tool failure, not a report
 * state — a silently ignored contraction would gate nothing while
 * claiming to.
 */
function parseFailOn(args: string[]): readonly GateClass[] {
  const tokens = args.filter((a) => a === '--fail-on' || a.startsWith('--fail-on='));
  if (tokens.length === 0) return HISTORICAL_CLASSES;
  if (tokens.length > 1) throw new Error('--fail-on given more than once');
  const raw = tokens[0].startsWith('--fail-on=')
    ? tokens[0].slice('--fail-on='.length)
    : args[args.indexOf(tokens[0]) + 1];
  const classes = (raw ?? '').split(',').map((c) => c.trim()).filter((c) => c !== '');
  if (classes.length === 0) {
    throw new Error(`--fail-on needs classes: ${GATE_CLASSES.join(', ')} (or all)`);
  }
  for (const c of classes) {
    if (c !== 'all' && !(GATE_CLASSES as readonly string[]).includes(c)) {
      throw new Error(`unknown --fail-on class "${c}" (valid: ${GATE_CLASSES.join(', ')}, all)`);
    }
  }
  if (classes.includes('all')) {
    const rest = classes.filter((c) => c !== 'all') as GateClass[];
    const merged = [...HISTORICAL_CLASSES];
    for (const c of rest) if (!merged.includes(c)) merged.push(c);
    return merged;
  }
  return classes as GateClass[];
}

/**
 * Parse an optional reusable baseline cache. Explicit baselines stay fixed;
 * `status` itself never advances any cache (ADR-0009 §5), so CI retries can
 * compare the same snapshot repeatedly.
 */
function parseBaseline(args: string[]): string | undefined {
  const tokens = args.filter((a) => a === '--baseline' || a.startsWith('--baseline='));
  if (tokens.length === 0) return undefined;
  if (tokens.length > 1) throw new Error('--baseline given more than once');
  const value = tokens[0].startsWith('--baseline=')
    ? tokens[0].slice('--baseline='.length)
    : args[args.indexOf(tokens[0]) + 1];
  if (!value) throw new Error('--baseline needs a cache file path');
  return value;
}

/**
 * Exit tier from the report, gated by --fail-on: only the selected classes
 * tier the run, at their GATE_TIERS ladder. The summary holds finding counts
 * (ADR-0009 §2), so a selected class tiers the run whenever one finding of
 * that class exists — whatever else sits on the same page. The full gate
 * (the default) reproduces the historical exit tier exactly.
 */
export function exitTier(report: StatusReport, gate: readonly GateClass[]): 0 | 1 | 2 {
  return gate.reduce<number>((tier, c) => Math.max(tier, report.summary[c] > 0 ? GATE_TIERS[c] : 0), 0) as 0 | 1 | 2;
}

/**
 * The flat finding list (ADR-0009 §2): every stale anchor, broken doc link
 * and missing symbol, one record each. A page whose state is broken without
 * a broken or missing finding behind it is a structural failure (missing
 * page file, unindexed module directory) — one page-level finding keeps the
 * gate able to see it. Drift under a Broken page survives: the hidden anchor
 * is exactly what worst-page aggregation used to swallow (#46).
 */
export function findingsOf(pages: readonly PageReport[]): Finding[] {
  if (pages.length === 0) {
    return [{ class: 'unchecked', page: '', subject: 'manifest', reason: 'no pages declared — nothing was checked' }];
  }
  const findings: Finding[] = [];
  for (const page of pages) {
    for (const anchor of page.anchors) {
      if (anchor.state === 'fresh') continue;
      findings.push({
        class: anchor.state,
        page: page.path,
        subject: anchor.symbol ?? anchor.target ?? anchor.reason,
        reason: anchor.reason,
        line: anchor.line,
      });
    }
    for (const link of page.links) {
      if (link.state === 'fresh') continue;
      findings.push({ class: 'broken', page: page.path, subject: link.target, reason: link.reason, line: link.line });
    }
    for (const symbol of page.missing) {
      findings.push({ class: 'missing', page: page.path, subject: symbol, reason: 'no anchor on this page' });
    }
    const severityFinding = findings.some(
      (finding) => finding.page === page.path && (finding.class === 'broken' || finding.class === 'missing'),
    );
    if (page.state === 'broken' && !severityFinding) {
      findings.push({
        class: 'broken',
        page: page.path,
        subject: page.path,
        reason: page.note ?? 'page state broken',
      });
    }
    const pageHasFindings = findings.some((finding) => finding.page === page.path);
    if (!pageHasFindings && page.anchors.length === 0 && page.links.length === 0) {
      findings.push({
        class: 'unchecked',
        page: page.path,
        subject: page.path,
        reason: UNCHECKED_PAGE_NOTE,
      });
    }
  }
  return findings;
}

/** Summary counts as finding counts per class — the only aggregation before the gate. */
export function findingSummary(findings: readonly Finding[]): StatusReport['summary'] {
  const summary = { broken: 0, drift: 0, ripple: 0, missing: 0, unchecked: 0 };
  for (const finding of findings) summary[finding.class] += 1;
  return summary;
}

/**
 * The Missing signal: public exports of the mapped module that no anchor
 * on the page names. An anchor covers its symbol whatever its freshness —
 * staleness is reported separately; internal symbols never count.
 */
function missingSymbols(module: string, cache: CacheData, anchored: Set<string>): string[] {
  const dir = normalizeModuleDir(module);
  return allSymbols(cache)
    .filter(
      (s) => s.visibility === 'public' && dirOf(s.file) === dir && !anchored.has(symbolId(s.file, s.name)),
    )
    .map((s) => symbolId(s.file, s.name))
    .sort();
}

/** True when the mapped module directory has at least one indexed file. */
function moduleIndexed(module: string, cache: CacheData): boolean {
  const dir = normalizeModuleDir(module);
  return Object.keys(cache.files).some((file) => dirOf(file) === dir);
}

function reportPage(
  entry: PageEntry,
  root: string,
  docRoot: string,
  cache: CacheData,
  baseline: Baseline,
): PageReport {
  const abs = path.join(root, docRoot, entry.path);
  let markdown: string;
  try {
    markdown = readFileSync(abs, 'utf8');
  } catch {
    return {
      path: entry.path,
      type: entry.type,
      state: 'broken',
      anchors: [],
      links: [],
      missing: [],
      note: 'page file missing',
    };
  }
  const pageFile = toPosix(path.relative(root, abs));
  const anchors = parseAnchors(markdown).map((anchor): AnchorReport => {
    const { payload } = anchor;
    const symbol = payload && symbolId(payload.file, payload.name);
    const check = checkAnchorLink(anchor, cache, pageFile);
    // Ripple only for anchors whose own fingerprint still matches: a
    // stale anchor is reported directly, never through its callees.
    const ripples = check.state === 'fresh' && symbol ? baseline.ripplesOf(symbol) : [];
    const verdict = anchorVerdict(check, ripples);
    const candidates = payload && check.reason === 'symbol gone'
      ? renameCandidates(payload, cache)
      : [];
    return {
      symbol,
      target: !payload || check.reason === 'anchor target mismatch' ? anchor.target : undefined,
      state: verdict.state,
      reason: verdict.reason,
      ripples,
      candidates,
      note: check.note,
      line: anchor.line,
    };
  });
  const links = parseDocLinks(markdown, entry.path, docRoot).map((link) => ({
    target: link.target,
    resolved: link.resolved,
    ...checkDocLink(link, root, docRoot),
    line: link.line,
  }));
  const missing =
    entry.type === 'module' && entry.module
      ? missingSymbols(entry.module, cache, new Set(anchors.flatMap((a) => a.symbol ? [a.symbol] : [])))
      : [];
  // A mapping that matches no indexed file would silently drop the coverage
  // guarantee — report it as loudly as any other stale claim.
  const unindexed =
    entry.type === 'module' && entry.module && !moduleIndexed(entry.module, cache)
      ? `module directory not indexed: ${normalizeModuleDir(entry.module)}`
      : undefined;
  // A page with no anchor and no doc link had nothing checked on it. Say so
  // rather than reporting it as accurate — the note is advice, never a state.
  const unchecked =
    anchors.length === 0 && links.length === 0 && !unindexed
      ? UNCHECKED_PAGE_NOTE
      : undefined;
  const note = unindexed ?? unchecked;
  return {
    path: entry.path,
    type: entry.type,
    // missing is broken-severity: a doc-gap page is as untrustworthy as a stale one
    state:
      missing.length > 0 || unindexed
        ? 'broken'
        : worstState([...anchors, ...links].map((r) => r.state)),
    anchors,
    links,
    missing,
    note,
  };
}

/** Default output: one freshness line per declared page — the whole tree at a glance. */
function tableLines(report: StatusReport, docRoot: string): string[] {
  const lines: string[] = [];
  if (report.pages.length === 0) return lines;
  lines.push(`${'STATE'.padEnd(7)} ${'TYPE'.padEnd(11)}PAGE`);
  for (const page of report.pages) {
    lines.push(`${page.state.padEnd(7)} ${page.type.padEnd(11)}${path.join(docRoot, page.path)}`);
  }
  return lines;
}

/** Drill-down: every stale anchor, broken doc link and missing page, with reasons. */
function detailLines(report: StatusReport, docRoot: string): string[] {
  const lines: string[] = [];
  for (const page of report.pages) {
    const staleAnchors = page.anchors.filter((a) => a.state !== 'fresh');
    const brokenLinks = page.links.filter((l) => l.state !== 'fresh');
    if (staleAnchors.length === 0 && brokenLinks.length === 0 && page.missing.length === 0 && !page.note) {
      continue;
    }
    lines.push('');
    lines.push(`${path.join(docRoot, page.path)} (${page.type})`);
    for (const anchor of staleAnchors) {
      const location = anchor.target === undefined ? anchor.symbol : `line ${anchor.line}: ${anchor.target}`;
      lines.push(`  ${anchor.state.padEnd(7)} ${location} — ${anchor.reason}`);
      if (anchor.note) lines.push(`    → ${anchor.note}`);
      for (const ripple of anchor.ripples) {
        lines.push(`    ${ripple.symbol} ${ripple.state} (via ${ripple.via}, ${ripple.depth} hop${ripple.depth === 1 ? '' : 's'})`);
      }
      for (const candidate of anchor.candidates) {
        lines.push(`    → maybe ${candidate}`);
      }
    }
    for (const link of brokenLinks) {
      lines.push(`  ${link.state.padEnd(7)} ${link.target} — ${link.reason}`);
    }
    for (const symbol of page.missing) {
      lines.push(`  ${'missing'.padEnd(7)} ${symbol} — no anchor on this page`);
    }
    if (page.note) lines.push(`  ${page.note}`);
  }
  return lines;
}

function summaryLine(report: StatusReport): string {
  const { broken, drift, ripple, missing, unchecked } = report.summary;
  const total = report.pages.length;
  const fresh = report.pages.filter((page) => page.state === 'fresh').length;
  if (total === 0) {
    return `0 pages: nothing was checked. Cache in ${CACHE_DIR}/, rebuildable at any time.`;
  }
  if (broken === 0 && drift === 0 && ripple === 0 && missing === 0) {
    if (unchecked > 0) {
      return `${total} pages: applicable checks passed; ${unchecked} had nothing checked.`;
    }
    return `${total} pages: all accurate.`;
  }
  // missing counts symbols, not pages: a page can be broken and still owe anchors
  let line = `${total} pages: ${broken} broken, ${drift} drift, ${ripple} ripple, ${fresh} fresh.`;
  if (missing > 0) line += ` ${missing} missing symbols.`;
  if (unchecked > 0) line += ` ${unchecked} unchecked.`;
  return line;
}

function baselineLine(baseline: RippleBaselineReport): string {
  if (baseline.source === 'explicit baseline') {
    return `Ripple baseline: explicit baseline (${baseline.path}).`;
  }
  if (baseline.available) return 'Ripple baseline: last snapshot written by init/refresh/--update-baseline.';
  return 'Ripple baseline: unavailable; Ripple is not evaluated on a first status.';
}

export async function runStatus(root: string, args: string[]): Promise<number> {
  const gate = parseFailOn(args);
  requireKnownFlags(args, ['--fail-on', '--baseline'], ['--json', '--update-baseline', '--require-baseline']);
  if (args.includes('--update-baseline')) requireFreshBuild();
  const json = args.includes('--json');
  const baselinePath = parseBaseline(args);
  const { config, previous, cache } = await currentCache(root, { persist: false });

  const explicitBaseline = baselinePath
    ? loadCacheFile(path.resolve(root, baselinePath))
    : undefined;
  const rippleBaseline = buildBaseline(explicitBaseline ?? previous, cache);
  const baselineReport: RippleBaselineReport = explicitBaseline
    ? { available: true, source: 'explicit baseline', path: baselinePath }
    : previous
      ? { available: true, source: 'last snapshot' }
      : { available: false, source: 'none' };
  if (args.includes('--require-baseline') && gate.includes('ripple') && !baselineReport.available) {
    throw new Error(
      'Ripple is gated but no baseline exists — run init or refresh, write one with status --update-baseline, or pass --baseline <cache>',
    );
  }

  const manifest = requireManifest(root, config.docRoot);
  const pages = manifest.pages.map((entry) =>
    reportPage(entry, root, config.docRoot, cache, rippleBaseline),
  );
  const findings = findingsOf(pages);
  const report: StatusReport = {
    pages,
    summary: findingSummary(findings),
    checks: {
      anchors: pages.reduce((count, page) => count + page.anchors.length, 0),
      docLinks: pages.reduce((count, page) => count + page.links.length, 0),
      pages: pages.length,
    },
    rippleBaseline: baselineReport,
    note: staleBuildNote(),
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const line of [
      ...tableLines(report, config.docRoot),
      ...detailLines(report, config.docRoot),
      '',
      summaryLine(report),
      baselineLine(report.rippleBaseline),
      ...(report.note ? [`→ ${report.note}`] : []),
    ]) {
      console.log(line);
    }
  }
  if (args.includes('--update-baseline')) saveCache(root, cache);
  return exitTier(report, gate);
}
