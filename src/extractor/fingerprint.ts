import { createHash } from 'node:crypto';
import { Query } from 'web-tree-sitter';
import type { Language, Node as SyntaxNode, Tree } from 'web-tree-sitter';
import { FINGERPRINT_HEX } from './types.js';
import type { Fingerprint, Span } from './types.js';

/**
 * Fingerprint machinery shared by every extractor: spans, comment cutting,
 * whitespace collapsing, hashing. Language parity starts here — two
 * extractors that hash the same text the same way make anchor verification
 * language-blind.
 */

/** Sortable byte range of a comment node. */
export type CommentRange = [start: number, end: number];
/** Sortable source range of a literal node; string indices, like `CommentRange`. */
export type LiteralRange = [start: number, end: number];

/**
 * Every comment range of a tree, sorted — the input `fingerprintOf`
 * cuts from hash text. The loop lives here, next to the cutting, so
 * the collection algorithm cannot drift between adapters; the query
 * text is a grammar fact and stays with each language (TS speaks
 * `comment`, Java `line_comment`/`block_comment`).
 */
export function collectComments(language: Language, tree: Tree, commentQuery: string): CommentRange[] {
  const comments: CommentRange[] = [];
  for (const { captures } of new Query(language, commentQuery).matches(tree.rootNode)) {
    const node = captures.find((c) => c.name === 'comment')?.node;
    if (node) comments.push([node.startIndex, node.endIndex]);
  }
  return comments.sort((a, b) => a[0] - b[0]);
}

/** Outer literal nodes whose exact source text, including whitespace, stays significant. */
export function collectLiterals(tree: Tree, literalTypes: readonly string[]): LiteralRange[] {
  return tree.rootNode
    .descendantsOfType([...literalTypes])
    .map((node) => [node.startIndex, node.endIndex] as LiteralRange)
    .sort((a, b) => a[0] - b[0]);
}

export function spanOf(node: SyntaxNode): Span {
  return {
    start: node.startIndex,
    end: node.endIndex,
    row: node.startPosition.row,
    col: node.startPosition.column,
  };
}

/**
 * Hash input for a span: comment ranges cut at AST granularity (a regex
 * would misfire on `//` inside string literals), literal source kept
 * verbatim, and whitespace collapsed only outside literals. Together
 * these keep comment-only and reflow-only edits from producing false
 * Drift signals while preserving behavior-changing literal whitespace.
 *
 * Slices the source STRING, never bytes: web-tree-sitter's node offsets
 * are string indices, and byte-slicing a Buffer with them shifts the
 * window by the multibyte excess above the span — a file with a single
 * em dash would hash the wrong bytes and every fingerprint below the
 * dash would drift when unrelated text above it changed.
 */
function cutComments(code: string, start: number, end: number, comments: CommentRange[]): string {
  const parts: string[] = [];
  let cursor = start;
  for (const [cs, ce] of comments) {
    if (ce <= cursor) continue;
    if (cs >= end) break;
    if (cs > cursor) parts.push(code.slice(cursor, cs));
    cursor = Math.max(ce, cursor);
  }
  if (cursor < end) parts.push(code.slice(cursor, end));
  return parts.join('\u0001');
}

function spanText(
  code: string,
  start: number,
  end: number,
  comments: CommentRange[],
  literalRanges: LiteralRange[],
): string {
  const pieces: string[] = [];
  const literals: string[] = [];
  let cursor = start;
  for (const [literalStart, literalEnd] of literalRanges) {
    if (literalEnd <= cursor) continue;
    if (literalStart >= end) break;
    const from = Math.max(literalStart, cursor);
    const to = Math.min(literalEnd, end);
    pieces.push(cutComments(code, cursor, from, comments));
    literals.push(code.slice(from, to));
    pieces.push(`\u0000${literals.length - 1}\u0000`);
    cursor = Math.max(literalEnd, cursor);
  }
  if (cursor < end) pieces.push(cutComments(code, cursor, end, comments));
  return pieces
    .join('')
    .replace(/\u0001/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\u0000(\d+)\u0000/g, (_, index) => literals[Number(index)]);
}

function hash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, FINGERPRINT_HEX);
}

/**
 * AST shape: node types plus terminal text, comments dropped. Whitespace
 * terminal nodes stay when the grammar treats them as content (for example
 * TSX `jsx_text`), while ordinary reflow remains absent from the tree.
 * The explicit stack avoids overflowing on deeply nested expressions.
 */
export function astShape(node: SyntaxNode): string {
  if (node.type.includes('comment')) return '';

  interface ShapeFrame {
    node: SyntaxNode;
    children: SyntaxNode[];
    nextChild: number;
    opened: boolean;
    start: number;
    emittedChild: boolean;
    pendingAnchor?: number;
    separatorIndex?: number;
  }

  const tokens: string[] = [];
  const frames: ShapeFrame[] = [];
  const push = (current: SyntaxNode): void => {
    frames.push({
      node: current,
      children: current.children,
      nextChild: 0,
      opened: false,
      start: tokens.length,
      emittedChild: false,
    });
  };
  push(node);

  while (frames.length > 0) {
    const frame = frames[frames.length - 1];

    if (frame.pendingAnchor !== undefined) {
      const produced = tokens.length > frame.pendingAnchor;
      if (!produced && frame.separatorIndex !== undefined) tokens.length = frame.separatorIndex;
      if (produced) frame.emittedChild = true;
      frame.pendingAnchor = undefined;
      frame.separatorIndex = undefined;
      continue;
    }

    if (!frame.opened) {
      if (frame.children.length === 0) {
        if (
          frame.node.text !== ''
          && (frame.node.text.trim() !== '' || frame.node.type === 'jsx_text')
        ) {
          tokens.push(`${frame.node.type}=${JSON.stringify(frame.node.text)}`);
        }
        frames.pop();
        continue;
      }
      frame.start = tokens.length;
      tokens.push(`(${frame.node.type} `);
      frame.opened = true;
      continue;
    }

    if (frame.nextChild < frame.children.length) {
      const child = frame.children[frame.nextChild++];
      if (child.type.includes('comment')) continue;
      frame.separatorIndex = frame.emittedChild ? tokens.length : undefined;
      if (frame.emittedChild) tokens.push(' ');
      frame.pendingAnchor = tokens.length;
      push(child);
      continue;
    }

    if (frame.emittedChild) tokens.push(')');
    else tokens.length = frame.start;
    frames.pop();
  }
  return tokens.join('');
}

/** Fingerprint of a signature/body span pair against the source text. */
export function fingerprintOf(
  code: string,
  signature: Span,
  body: Span,
  comments: CommentRange[],
  literalRanges: LiteralRange[],
  bodyStructure?: string,
): Fingerprint {
  const bodyText = spanText(code, body.start, body.end, comments, literalRanges);
  return {
    signature: hash(spanText(code, signature.start, signature.end, comments, literalRanges)),
    body: hash(bodyStructure === undefined ? bodyText : JSON.stringify([bodyText, bodyStructure])),
  };
}
