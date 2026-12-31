import path from 'node:path';
import { allSymbols } from './cache.js';
import type { CacheData } from './cache.js';
import { dirOf } from './paths.js';
import { symbolId } from './extractor/types.js';
import type { Ripple } from './ripple.js';
import { FINGERPRINT_HEX } from './extractor/types.js';
import type { Fingerprint, SymbolRecord } from './extractor/types.js';

/**
 * Anchors: plain markdown links whose title carries the whole machine
 * payload — `[text](target "c2d:<file>#<name>:<sig>.<body>")`. The URL
 * stays a normal, clickable link for Readers; local targets must match the payload file.
 */

/** A link claiming to be a `c2d:` anchor, even when its title is malformed. */
export interface Anchor {
  /** Link URL exactly as written. */
  target: string;
  title: string;
  /** 0-based start of the title contents, after the opening quote. */
  titleOffset: number;
  payload?: AnchorPayload;
  /** 1-based line of the anchor within the page. */
  line: number;
}

/** Markdown link with an optional double-quoted title. */
const LINK_RE = /\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"([^"]*)")?\s*\)/dg;
const INLINE_CODE_RE = /(?<![`\\])(`+)(?!`)[^\r\n]*?(?<!`)\1(?!`)/g;

/** Anchor payload: `c2d:<file>#<name>:<sig>.<body>` (hex hashes, fixed length). */
const PAYLOAD_RE = new RegExp(
  `^c2d:(.+)#([\\w$]+):([0-9a-f]{${FINGERPRINT_HEX}})\\.([0-9a-f]{${FINGERPRINT_HEX}})$`,
);

/** A markdown link as written: text, URL, optional title. */
export interface MarkdownLink {
  text: string;
  target: string;
  title?: string;
  titleOffset?: number;
  /** 0-based offset of the link within the page (the `[`). */
  index: number;
  /** 1-based line of the link within the page. */
  line: number;
}

/** Every inline markdown link in the page, anchors and ordinary links alike. */
export function parseMarkdownLinks(markdown: string): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  for (const m of maskCodeExamples(markdown).matchAll(LINK_RE)) {
    const [textStart, textEnd] = m.indices![1];
    links.push({
      text: markdown.slice(textStart, textEnd),
      target: m[2],
      title: m[3],
      titleOffset: m.indices?.[3]?.[0],
      index: m.index,
      line: markdown.slice(0, m.index).split('\n').length,
    });
  }
  return links;
}

/** Ignore code examples without shifting link offsets or line numbers. */
function maskCodeExamples(markdown: string): string {
  let fence: string | undefined;
  return markdown.split('\n').map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && marker[2].trim() === '') fence = undefined;
      return ' '.repeat(line.length);
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
      return ' '.repeat(line.length);
    }
    return line.replace(INLINE_CODE_RE, (code) => ' '.repeat(code.length));
  }).join('\n');
}

/** The machine payload of an anchor, without the surrounding link. */
export interface AnchorPayload {
  file: string;
  name: string;
  fingerprint: Fingerprint;
}

/** The anchor payload in a link title, when the title carries one. */
export function parseAnchorTitle(title: string): AnchorPayload | undefined {
  const payload = PAYLOAD_RE.exec(title);
  if (!payload) return undefined;
  return {
    file: payload[1],
    name: payload[2],
    fingerprint: { signature: payload[3], body: payload[4] },
  };
}

export function parseAnchors(markdown: string): Anchor[] {
  const anchors: Anchor[] = [];
  for (const link of parseMarkdownLinks(markdown)) {
    if (!link.title?.startsWith('c2d:') || link.titleOffset === undefined) continue;
    anchors.push({
      target: link.target,
      title: link.title,
      titleOffset: link.titleOffset,
      payload: parseAnchorTitle(link.title),
      line: link.line,
    });
  }
  return anchors;
}

/**
 * Freshness of one anchor (and, as the worst of its anchors, of a page).
 * `ripple`: the anchor's own fingerprint still matches, but a callee
 * under it went stale since the last status (ADR-0004) — weaker
 * evidence than drift, so it ranks below it.
 */
export type AnchorState = 'fresh' | 'drift' | 'broken' | 'ripple';

/** '' when fresh; why the anchor is stale otherwise. */
export type AnchorReason =
  | ''
  | 'symbol gone'
  | 'signature changed'
  | 'body changed'
  | 'callee went stale'
  | 'invalid anchor title'
  | 'anchor target mismatch';

export interface AnchorCheck {
  state: AnchorState;
  reason: AnchorReason;
  /**
   * Advisory for one exact broken shape (ADR-0006): the written
   * fingerprint names a real later overload while verification resolves
   * to the first declaration in file order. Carries the payload to
   * paste; absent for every other anchor.
   */
  note?: string;
}

/**
 * Resolve an anchor against the current symbol cache. Lookup is by
 * file + name only — the row in a symbol id is cache-local, so line
 * shifts never break an anchor. Overloads therefore resolve to the
 * first declaration in file order, whatever its visibility (ADR-0006).
 */
export function checkAnchor(anchor: AnchorPayload, cache: CacheData): AnchorCheck {
  const symbols = cache.files[anchor.file]?.symbols ?? [];
  const symbol = symbols.find((s) => s.name === anchor.name);
  if (!symbol) return { state: 'broken', reason: 'symbol gone' };
  if (symbol.fingerprint.signature !== anchor.fingerprint.signature) {
    return { state: 'broken', reason: 'signature changed', note: overloadNote(anchor, symbols) };
  }
  if (symbol.fingerprint.body !== anchor.fingerprint.body) {
    return { state: 'drift', reason: 'body changed' };
  }
  return { state: 'fresh', reason: '' };
}

/** Verify both the symbol fingerprint and the source path of a page's local anchor link. */
export function checkAnchorLink(anchor: Anchor, cache: CacheData, pageFile: string): AnchorCheck {
  const { payload, target } = anchor;
  if (!payload) return { state: 'broken', reason: 'invalid anchor title' };

  const check = checkAnchor(payload, cache);
  if (check.state === 'broken' || /^(?:https?:)?\/\//i.test(target)) return check;

  let sourcePath: string;
  try {
    sourcePath = decodeURIComponent(target.split(/[?#]/, 1)[0]);
  } catch {
    return { state: 'broken', reason: 'anchor target mismatch' };
  }
  if (!sourcePath || path.posix.isAbsolute(sourcePath) ||
      path.posix.join(dirOf(pageFile), sourcePath) !== payload.file) {
    return { state: 'broken', reason: 'anchor target mismatch' };
  }
  return check;
}

/**
 * The one ADR-0006 blind spot worth spelling out: the payload names a
 * real later overload, the rule wants the first declaration's — say so
 * and hand the payload over, rather than a bare `signature changed`. An
 * invented fingerprint matches no declaration and gets no note.
 */
function overloadNote(anchor: AnchorPayload, symbols: SymbolRecord[]): string | undefined {
  const family = symbols.filter((s) => s.name === anchor.name);
  const at = family.findIndex(
    (s) =>
      s.fingerprint.signature === anchor.fingerprint.signature &&
      s.fingerprint.body === anchor.fingerprint.body,
  );
  if (at < 1) return undefined;
  const first = family[0].fingerprint;
  return (
    `fingerprint matches overload ${at + 1} of ${family.length}; anchors verify against ` +
    `the first declaration in file order, whatever its visibility — ` +
    `c2d:${anchor.file}#${anchor.name}:${first.signature}.${first.body}`
  );
}

/**
 * Advisory rename candidates for a vanished anchor (ADR-0004), ≤3,
 * ranked: an exact signature fingerprint (a pure move), the same name
 * elsewhere, then an unchanged body fingerprint — a pure rename's
 * signature necessarily changed, because it carries the name. Within a
 * tier an untouched body ranks first, ties break alphabetically, and
 * the whole list never affects a state or an exit code.
 */
export function renameCandidates(anchor: AnchorPayload, cache: CacheData): string[] {
  const key = (s: { file: string; name: string }) => symbolId(s.file, s.name);
  const rank = (s: SymbolRecord): number => {
    if (s.fingerprint.signature === anchor.fingerprint.signature) return 0;
    if (s.name === anchor.name) return 1;
    if (s.fingerprint.body === anchor.fingerprint.body) return 2;
    return 3;
  };
  // within a first- or second-tier tie, an untouched body looks like the purer move/rename
  const purerMove = (s: SymbolRecord) => s.fingerprint.body === anchor.fingerprint.body;
  return allSymbols(cache)
    .filter((s) => key(s) !== key(anchor) && rank(s) < 3)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        Number(purerMove(b)) - Number(purerMove(a)) ||
        key(a).localeCompare(key(b)),
    )
    .map(key)
    .slice(0, 3);
}

/** The ladder as one ordering: broken > drift > ripple > fresh. */
const STATE_RANK: Record<AnchorState, number> = { broken: 3, drift: 2, ripple: 1, fresh: 0 };

/** The worse of two states — the ladder defined once, consumed everywhere. */
export function worse(a: AnchorState, b: AnchorState): AnchorState {
  return STATE_RANK[a] >= STATE_RANK[b] ? a : b;
}

/** An anchor's verdict: the state and its reason as one typed fact. */
export interface AnchorVerdict {
  state: AnchorState;
  reason: AnchorReason;
}

/**
 * Judge one anchor: ripple applies only when the check itself is
 * fresh — a stale anchor is reported directly, never through its
 * callees. The pairing of state to reason lives here and nowhere else.
 */
export function anchorVerdict(check: AnchorCheck, ripples: readonly Ripple[]): AnchorVerdict {
  if (check.state === 'fresh' && ripples.length > 0) {
    return { state: 'ripple', reason: 'callee went stale' };
  }
  return { state: check.state, reason: check.reason };
}
