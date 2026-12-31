import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, Query, Node as SyntaxNode } from 'web-tree-sitter';
import type { Tree } from 'web-tree-sitter';
import { collectComments, collectLiterals, fingerprintOf, spanOf } from './fingerprint.js';
import type { CommentRange, LiteralRange } from './fingerprint.js';
import type { Extractor, FileRefs, ImportBinding, Span, SymbolKind, SymbolRecord } from './types.js';
import { noRefs, refCollector, symbolId } from './types.js';

/**
 * The Rust extractor: crate-root items plus the direct methods of the
 * file's top-level impls — the Java shape (types own their methods;
 * nested modules and their items stay out). Plain `pub` is public;
 * every restricted `pub(...)` form, `pub(crate)` included, is internal.
 * A trait method without a body parses as `function_signature_item`, a
 * different node type, so there is no body to fingerprint. Call refs
 * per ADR-0004 keep the never-false direction: bare calls,
 * `Self::method`, same-file receiver calls and imports/heritage are
 * reported; other paths and chains name no caller and report nothing.
 * A `use` normalizes to its last path segment — brace selectors bind
 * each plain name, renames and wildcards claim nothing — and
 * `resolveImport` settles it by unique indexed-file suffix, so external
 * crates resolve nothing.
 */

const require = createRequire(import.meta.url);

const RUST_PKG_ROOT = path.dirname(require.resolve('tree-sitter-rust/package.json'));
const RUST_WASM = path.join(RUST_PKG_ROOT, 'tree-sitter-rust.wasm');

let parserInit: Promise<void> | undefined;
let languagePromise: Promise<Language> | undefined;

function getLanguage(): Promise<Language> {
  languagePromise ??= Language.load(RUST_WASM);
  return languagePromise;
}

/** Captures a declaration plus its name; the decl node drives span logic. */
const QUERY = `
  (struct_item name: (type_identifier) @name) @decl
  (enum_item name: (type_identifier) @name) @decl
  (union_item name: (type_identifier) @name) @decl
  (type_item name: (type_identifier) @name) @decl
  (trait_item name: (type_identifier) @name) @decl
  (function_item name: (identifier) @name) @decl
`;

/**
 * Call-ref sites per ADR-0004: bare calls, method calls by their field
 * shape, and heritage through an impl trait. Qualified calls and `new`
 * stay outside this query: they need path decoding, and an arbitrary
 * path must not become a name claim.
 */
const REF_QUERY = `
  (call_expression function: (identifier) @callee) @invocation
  (call_expression function: (field_expression) @member) @invocation
  (call_expression function: (scoped_identifier path: (identifier) @path name: (identifier) @callee)) @qualified
  (impl_item trait: (type_identifier) @callee)
`;

/** Receiver-type declarations (#41): parameters, typed locals and fields. */
const TYPE_QUERY = `
  (parameter (identifier) @name type: (_) @type)
  (let_declaration pattern: (identifier) @name type: (_) @type)
  (field_declaration name: (field_identifier) @name type: (_) @type)
`;

/** Comment node shapes of the Rust grammar. */
const COMMENT_QUERY = `[(line_comment) (block_comment)] @comment`;
const LITERAL_TYPES = ['string_literal', 'raw_string_literal', 'char_literal'];

/** Whole use declarations — the path selector shapes are decoded here. */
const IMPORT_QUERY = `(use_declaration) @use`;

/** The body wrapper a direct impl method sits under on its way to its impl. */
const TYPE_BODIES = new Set(['declaration_list']);

/** tree-sitter node type → SymbolKind. Unions are classes (no core change). */
const KINDS: Record<string, SymbolKind> = {
  struct_item: 'class',
  enum_item: 'enum',
  union_item: 'class',
  type_item: 'type',
  trait_item: 'interface',
  function_item: 'function',
};

/** Items that own methods and can surface as a same-file receiver type. */
const TYPE_DEFS = new Set(['struct_item', 'enum_item', 'union_item', 'trait_item', 'type_item']);

/**
 * Visibility by Rust access rules: plain `pub` is public; a restricted
 * `pub(...)` form, `pub(crate)` included, stays within the crate.
 */
function visibilityOf(decl: SyntaxNode): 'public' | 'internal' {
  const modifier = decl.namedChildren.find((child) => child.type === 'visibility_modifier');
  return modifier && modifier.text === 'pub' ? 'public' : 'internal';
}

/** True when decl sits directly under the source file. */
function isTopLevel(decl: SyntaxNode): boolean {
  return decl.parent?.type === 'source_file';
}

/**
 * True when decl is a method of a file's top-level impl — the only
 * member functions that are symbols. Nested modules are namespaces, not
 * types of their own, so their functions stay out too.
 */
function isMethodOfTopLevelImpl(decl: SyntaxNode): boolean {
  if (decl.type !== 'function_item') return false;
  let type: SyntaxNode | null | undefined = decl.parent;
  while (type && TYPE_BODIES.has(type.type)) type = type.parent;
  return !!type && type.type === 'impl_item' && type.parent?.type === 'source_file';
}

/** Parse a file once; both extract and extractRefs share the preamble. */
async function parseTree(code: string) {
  parserInit ??= Parser.init();
  await parserInit;
  const language = await getLanguage();
  const parser = new Parser();
  parser.setLanguage(language);
  return { language, tree: parser.parse(code) };
}

/**
 * Attribute a ref site: bare and member calls belong to the enclosing
 * top-level function or impl method; heritage belongs to the top-level
 * impl itself. Initializers and nested-module content name no caller
 * and yield nothing — a tolerated missing edge, never a false one.
 */
function callerOf(node: SyntaxNode): string | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'function_item' && (isTopLevel(current) || isMethodOfTopLevelImpl(current))) {
      return current.childForFieldName('name')?.text ?? undefined;
    }
    if (current.type === 'impl_item' && isTopLevel(current)) {
      return current.childForFieldName('type')?.text;
    }
    if (current.type === 'source_file') break;
  }
  return undefined;
}

/** The final segment of a Rust path, e.g. `demo::deep::Thing` → `Thing`. */
function finalPathSegment(pathNode: SyntaxNode): string | undefined {
  if (pathNode.type === 'type_identifier') return pathNode.text;
  return pathNode.namedChildren.filter((child) => child.type === 'identifier').at(-1)?.text;
}

/** The root name of a declared type: `Vec<Item>` → `Vec`, `demo::Base` → `Base`. */
function rootTypeName(type: SyntaxNode): string | undefined {
  if (type.type === 'type_identifier') return type.text;
  if (type.type === 'generic_type' || type.type === 'scoped_type_identifier') {
    return finalPathSegment(type);
  }
  return undefined; // references, tuples, function types — no root, claim nothing
}

/**
 * Local name → declared root type, from parameters, typed locals and
 * fields (#41). The map a method call's receiver consults: if the
 * declared type names no repo symbol, the runtime method is not ours
 * to claim.
 */
function collectTypeDecls(language: Language, tree: Tree): Map<string, string> {
  const decls = new Map<string, string>();
  for (const { captures } of new Query(language, TYPE_QUERY).matches(tree.rootNode)) {
    const type = captures.find((capture) => capture.name === 'type')?.node;
    const name = captures.find((capture) => capture.name === 'name')?.node;
    const root = type && rootTypeName(type);
    if (root && name) decls.set(name.text, root);
  }
  return decls;
}

/** Names of the file's top-level types — a receiver of one of these is same-file surface. */
function collectTopLevelTypeNames(language: Language, tree: Tree): Set<string> {
  const names = new Set<string>();
  for (const { captures } of new Query(language, QUERY).matches(tree.rootNode)) {
    const decl = captures.find((capture) => capture.name === 'decl')?.node;
    if (decl && TYPE_DEFS.has(decl.type) && isTopLevel(decl)) {
      const name = decl.childForFieldName('name')?.text;
      if (name) names.add(name);
    }
  }
  return names;
}

/** Whole use declarations → the file's claim table; path shapes decode below. */
function readImports(language: Language, tree: Tree): FileRefs['imports'] {
  const imports: FileRefs['imports'] = Object.create(null);
  for (const { captures } of new Query(language, IMPORT_QUERY).matches(tree.rootNode)) {
    const declaration = captures.find((capture) => capture.name === 'use')?.node;
    if (!declaration) continue;
    for (const [name, binding] of importBindings(declaration)) imports[name] = binding;
  }
  return imports;
}

/**
 * One use declaration → normalized bindings for the cascade. A plain
 * path binds its last segment; brace selectors bind each plain name;
 * renames (`as`) and wildcards (`*`) claim nothing, so a local alias or
 * glob can never mint a false edge. The leading `crate::` segment is
 * dropped, while `self::` is kept as a source-root path.
 */
function importBindings(declaration: SyntaxNode): [string, ImportBinding][] {
  const useRoot = declaration.namedChildren.find(
    (child) =>
      child.type === 'scoped_identifier' ||
      child.type === 'scoped_use_list' ||
      child.type === 'identifier' ||
      child.type === 'use_as_clause' ||
      child.type === 'use_wildcard',
  );
  if (!useRoot) return [];

  if (useRoot.type === 'scoped_use_list') {
    const prefix = useRoot.namedChildren.find((child) => child.type !== 'use_list');
    const list = useRoot.namedChildren.find((child) => child.type === 'use_list');
    if (!prefix || !list) return [];
    const segments = prefix.text.split('::');
    if (segments[0] === 'crate') segments.shift();
    return useListBindings(segments, list);
  }

  if (useRoot.type === 'use_wildcard') return [];
  if (useRoot.type === 'use_as_clause') {
    const sourcePath = useRoot.namedChildren[0]?.text.split('::') ?? [];
    if (sourcePath[0] === 'crate') sourcePath.shift();
    const name = sourcePath.at(-1)!;
    return [[name, { kind: 'named', imported: name, source: `${sourcePath.join('/')}.rs` }]];
  }

  const segments = (useRoot.type === 'scoped_identifier' ? useRoot.text : useRoot.text).split('::');
  if (segments[0] === 'crate') segments.shift();
  const name = segments.at(-1)!;
  return [[name, { kind: 'named', imported: name, source: `${segments.join('/')}.rs` }]];
}

/** Bind each plain brace-list item to its prefix; aliases and globs claim nothing. */
function useListBindings(prefix: string[], list: SyntaxNode): [string, ImportBinding][] {
  const bindings: [string, ImportBinding][] = [];
  for (const item of list.namedChildren) {
    if (item.type === 'use_wildcard' || item.type === 'use_as_clause') continue;
    const segments = item.text.split('::');
    const name = segments.at(-1)!;
    const source = [...prefix, ...segments].join('/');
    bindings.push([name, { kind: 'named', imported: name, source: `${source}.rs` }]);
  }
  return bindings;
}

/**
 * The calls pass. Bare calls and heritage go straight to the shared
 * accumulator. A member call reports only when its receiver's type
 * names a repo symbol (#41): `self` and same-file top-level types claim
 * bare; imported types claim against the binding's source; anything
 * else reports nothing. Qualified calls such as `demo::Thing::make()`
 * and chained tails are deliberate blind spots — the missing-edge
 * direction.
 */
function readCalls(language: Language, tree: Tree, imports: FileRefs['imports']): FileRefs['callers'] {
  const typeDecls = collectTypeDecls(language, tree);
  const topLevel = collectTopLevelTypeNames(language, tree);
  const refs = refCollector();

  /**
   * How a type name may be claimed: same-file types bare, imported
   * types against the binding's source (resolveImport settles repo vs
   * external), every other name no claim — Rust has no package-path
   * statement to infer a candidate from.
   */
  function typeClaim(typeName: string): { bare?: boolean; source?: string } | undefined {
    if (topLevel.has(typeName)) return { bare: true };
    const binding = imports[typeName];
    return binding?.kind === 'named' ? { source: binding.source } : undefined;
  }

  /**
   * How a member call on this receiver may be claimed, per the rule
   * above; undefined when the receiver names nothing of ours. A
   * self-typed receiver resolves in the enclosing impl; an undeclared
   * identifier claims nothing.
   */
  function memberClaim(receiver: SyntaxNode): { bare?: boolean; source?: string } | undefined {
    if (receiver.type === 'self') return { bare: true };
    if (receiver.type !== 'identifier') return undefined;
    return typeClaim(typeDecls.get(receiver.text) ?? receiver.text);
  }

  for (const { captures } of new Query(language, REF_QUERY).matches(tree.rootNode)) {
    const qualified = captures.find((capture) => capture.name === 'qualified')?.node;
    if (qualified) {
      const callee = captures.find((capture) => capture.name === 'callee')?.node;
      const path = captures.find((capture) => capture.name === 'path')?.node;
      const name = callee?.text;
      if (!callee || !name || path?.type !== 'identifier') continue;
      const claim = typeClaim(path.text);
      if (!claim) continue;
      if (!(name in imports) && claim.source) {
        imports[name] = { kind: 'named', imported: name, source: claim.source };
      }
      refs.note(callerOf(callee), name);
      continue;
    }
    const invocation = captures.find((capture) => capture.name === 'invocation')?.node;
    if (invocation) {
      const member = captures.find((capture) => capture.name === 'member')?.node;
      const callee =
        member?.namedChildren.find((child) => child.type === 'field_identifier') ??
        captures.find((capture) => capture.name === 'callee')?.node;
      const name = callee?.text;
      if (!callee || !name) continue;
      if (!member) {
        refs.note(callerOf(callee), name); // bare call
        continue;
      }
      const receiver = member.namedChildren.find((child) => child.type !== 'field_identifier');
      const claim = receiver ? memberClaim(receiver) : undefined;
      if (!claim) continue;
      // A member claim never overwrites an explicit use of the same
      // name: the overwrite would point the call at the wrong module.
      if (!(name in imports) && claim.source) {
        imports[name] = { kind: 'named', imported: name, source: claim.source };
      }
      refs.note(callerOf(callee), name);
      continue;
    }
    const traitNode = captures.find((capture) => capture.name === 'callee')?.node;
    if (!traitNode) continue;
    refs.note(callerOf(traitNode), traitNode.text);
  }
  return refs.finish();
}

function makeRecord(
  code: string,
  decl: SyntaxNode,
  name: string,
  file: string,
  comments: CommentRange[],
  literals: LiteralRange[],
): SymbolRecord {
  const bodyNode = decl.childForFieldName('body');
  const signature: Span = {
    start: decl.startIndex,
    end: bodyNode ? bodyNode.startIndex : decl.endIndex,
    row: decl.startPosition.row,
    col: decl.startPosition.column,
  };
  const body = spanOf(bodyNode ?? decl);
  return {
    name,
    kind: KINDS[decl.type],
    file,
    signature,
    body,
    visibility: visibilityOf(decl),
    fingerprint: fingerprintOf(code, signature, body, comments, literals),
  };
}

export function createRustExtractor(): Extractor {
  return {
    languageId: 'rust',
    extensions: ['.rs'],
    async extract(code, file) {
      const { language, tree } = await parseTree(code);
      if (!tree) return [];
      const query = new Query(language, QUERY);
      const comments = collectComments(language, tree, COMMENT_QUERY);
      const literals = collectLiterals(tree, LITERAL_TYPES);

      const records: SymbolRecord[] = [];
      for (const { captures } of query.matches(tree.rootNode)) {
        const decl = captures.find((capture) => capture.name === 'decl')?.node;
        const nameNode = captures.find((capture) => capture.name === 'name')?.node;
        if (!decl || !nameNode) continue;
        if (!isTopLevel(decl) && !isMethodOfTopLevelImpl(decl)) continue;

        const name = code.slice(nameNode.startIndex, nameNode.endIndex);
        records.push(makeRecord(code, decl, name, file, comments, literals));
      }
      return records;
    },
    async extractRefs(code) {
      const { language, tree } = await parseTree(code);
      if (!tree) return noRefs();

      // prototype-less: `toString` and friends are ordinary Rust method
      // names here, and must stay plain keys (#21)
      const imports = readImports(language, tree);
      return { imports, callers: readCalls(language, tree, imports) };
    },
    resolveImport(_file, binding, index) {
      if (binding.kind !== 'named') return undefined;
      const { imported, source } = binding;
      const matches = index.matching(source);
      if (matches.length === 0) return undefined; // external crate: no indexed source
      if (matches.length !== 1) return undefined; // ambiguous across roots
      return index.at(matches[0])?.includes(imported) ? symbolId(matches[0], imported) : undefined;
    },
  };
}
