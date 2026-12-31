import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, Query, Node as SyntaxNode } from 'web-tree-sitter';
import type { Tree } from 'web-tree-sitter';
import { collectComments, collectLiterals, fingerprintOf, spanOf } from './fingerprint.js';
import type { CommentRange, LiteralRange } from './fingerprint.js';
import type { Extractor, FileRefs, ImportBinding, Span, SymbolKind, SymbolRecord } from './types.js';
import { noRefs, refCollector, symbolId } from './types.js';

/**
 * The Scala extractor: top-level objects, classes, traits and type
 * aliases plus Scala-3 top-level defs, and the direct defs of top-level
 * types — the Java shape (types own their members; nested and local
 * declarations stay out). Scala has no `public` keyword: everything is
 * public unless a `private`/`protected` modifier marks it internal
 * (scoped `private[demo]` and `private[this]` included); `sealed`
 * restricts extension, not access. A def without a body parses as
 * `function_declaration` — a different node type — so a trait's abstract
 * members are not symbols: there is no body to fingerprint. Call refs
 * per ADR-0004 mirror Java: bare calls and `new` go straight to the
 * accumulator, `extends`/`with` heritage belongs to the top-level type,
 * and a member call reports only when its receiver's type names a repo
 * symbol (#41) — same-file top-level types bare, imported types against
 * the binding's source, other names as a same-package claim settled by
 * `resolveImport`'s unique-suffix match. Infix operators are real method
 * calls in Scala (`a + b` is `a.+(b)`) yet report nothing: field use
 * makes operator names pure noise, and a missing edge is the tolerated
 * direction, never a false one (ADR-0004). Braced Scala-2 packages
 * (`package demo { … }`) are a documented blind spot: their declarations
 * sit under the package clause, not the compilation unit.
 */

const require = createRequire(import.meta.url);

const SCALA_PKG_ROOT = path.dirname(require.resolve('tree-sitter-scala/package.json'));
const SCALA_WASM = path.join(SCALA_PKG_ROOT, 'tree-sitter-scala.wasm');

let parserInit: Promise<void> | undefined;
let languagePromise: Promise<Language> | undefined;

function getLanguage(): Promise<Language> {
  languagePromise ??= Language.load(SCALA_WASM);
  return languagePromise;
}

/** Captures a declaration plus its name; the decl node drives span logic. */
const QUERY = `
  (object_definition name: (identifier) @name) @decl
  (class_definition name: (identifier) @name) @decl
  (trait_definition name: (identifier) @name) @decl
  (type_definition name: (type_identifier) @name) @decl
  (function_definition name: (identifier) @name) @decl
`;

/**
 * Call-ref sites per ADR-0004: any call by its function shape (bare via
 * the identifier, member via the field_expression's `field`), `new`, and
 * `extends`/`with` heritage (every named child of the clause is a parent
 * type). Operators, postfix eta-expansions (`helper _`) and plain value
 * references are no call sites and match nothing.
 */
const REF_QUERY = `
  (call_expression function: (identifier) @callee) @invocation
  (call_expression function: (field_expression) @member) @invocation
  (instance_expression (type_identifier) @callee)
  (instance_expression (stable_type_identifier) @scoped)
  (extends_clause (_) @callee)
`;

/**
 * Receiver-type declarations (#41): a local name whose declared type
 * says whether a member call on it can resolve to a repo symbol at all.
 * Generic types count by their root name (`Map[String, Int]` → `Map`);
 * a pattern that is not a simple identifier (`val (a, b) = …`) binds
 * nothing. The name capture comes FIRST deliberately: against this
 * grammar the web-tree-sitter query compiler rejects a pattern whose
 * second child carries another field spec (`type: … pattern: …`), while
 * the reversed order compiles and matches identically — child specs in
 * a pattern are unordered without anchors.
 */
const TYPE_QUERY = `
  (val_definition pattern: (identifier) @name type: (_) @type)
  (var_definition pattern: (identifier) @name type: (_) @type)
  (parameter name: (identifier) @name type: (_) @type)
  (class_parameter name: (identifier) @name type: (_) @type)
`;

/** Comment node shapes of the Scala grammar. */
const COMMENT_QUERY = `[(comment) (block_comment)] @comment`;
const LITERAL_TYPES = ['string', 'interpolated_string_expression', 'character_literal'];

/** Whole import declarations — the selector shapes are decoded here, not in a query. */
const IMPORT_QUERY = `(import_declaration) @import`;

/** The file's package declaration — same-package claims resolve through it (#41). */
const PACKAGE_QUERY = `(package_clause) @package`;

/** The body wrapper a member def sits under on its way to its type declaration. */
const TYPE_BODIES = new Set(['template_body']);

/** tree-sitter node type → SymbolKind. Objects are singleton classes. */
const KINDS: Record<string, SymbolKind> = {
  object_definition: 'class',
  class_definition: 'class',
  trait_definition: 'interface',
  type_definition: 'type',
  function_definition: 'function',
};

/** Type-ish definitions — heritage and receiver rules concern types, not defs. */
const TYPE_DEFS = new Set(['object_definition', 'class_definition', 'trait_definition', 'type_definition']);

/**
 * The `modifiers` node, when present. tree-sitter-scala exposes it as a
 * plain named child; the access keywords live inside an
 * `access_modifier` wrapper (anonymous tokens within), so the check is
 * on the node's text with word boundaries — no other modifier
 * (`sealed`, `implicit`, `override`, …) or annotation name contains
 * `private`/`protected` as a standalone word.
 */
function modifiersOf(decl: SyntaxNode): SyntaxNode | undefined {
  return decl.namedChildren.find((c) => c.type === 'modifiers');
}

/**
 * Visibility by Scala access rules (see the header comment): the
 * language's default is public, `private`/`protected` in any form are
 * internal.
 */
function visibilityOf(decl: SyntaxNode): 'public' | 'internal' {
  const mods = modifiersOf(decl);
  return mods && /\b(?:private|protected)\b/.test(mods.text) ? 'internal' : 'public';
}

/** True when decl sits directly under the compilation unit. */
function isTopLevel(decl: SyntaxNode): boolean {
  return decl.parent?.type === 'compilation_unit';
}

/**
 * True when decl is a def of a top-level type — the only member defs
 * that are symbols. Nested types are not types of their own here, so
 * their defs stay out too, and a bodyless def parses as
 * `function_declaration` and never enters the query.
 */
function isDefOfTopLevelType(decl: SyntaxNode): boolean {
  if (decl.type !== 'function_definition') return false;
  let type: SyntaxNode | null | undefined = decl.parent;
  while (type && TYPE_BODIES.has(type.type)) type = type.parent;
  return !!type && TYPE_DEFS.has(type.type) && type.parent?.type === 'compilation_unit';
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
 * Attribute a ref site: calls and `new` belong to the enclosing
 * top-level def (member defs of top-level types included — methods are
 * symbols here, finer-grained than TS); heritage belongs to the
 * top-level type, which the walk reaches without entering a
 * template_body. Def initializers (`val x = make()`) and nested-type
 * content have no caller symbol and yield nothing (a tolerated missing
 * edge, never a false one).
 */
function callerOf(node: SyntaxNode): string | undefined {
  let sawTypeBody = false;
  for (let cur = node.parent; cur; cur = cur.parent) {
    // top-level defs (Scala 3) and member defs of top-level types are alike symbols
    if (cur.type === 'function_definition' && (isTopLevel(cur) || isDefOfTopLevelType(cur))) {
      return cur.childForFieldName('name')?.text ?? undefined;
    }
    if (TYPE_BODIES.has(cur.type)) sawTypeBody = true;
    if (TYPE_DEFS.has(cur.type) && isTopLevel(cur)) {
      return sawTypeBody ? undefined : (cur.childForFieldName('name')?.text ?? undefined);
    }
  }
  return undefined;
}

/** The final segment of a dotted type, e.g. `demo.deep.Thing` → `Thing`. */
function finalTypeSegment(stable: SyntaxNode): string | undefined {
  return stable.namedChildren.filter((c) => c.type === 'type_identifier').at(-1)?.text;
}

/** The root name of a declared type: `Map[String, Int]` → `Map`, `demo.other.Base` → `Base`. */
function rootTypeName(type: SyntaxNode): string | undefined {
  if (type.type === 'type_identifier') return type.text;
  if (type.type === 'stable_type_identifier') return finalTypeSegment(type);
  if (type.type === 'generic_type') {
    const base = type.namedChildren.find(
      (c) => c.type === 'type_identifier' || c.type === 'stable_type_identifier',
    );
    return base ? (base.type === 'type_identifier' ? base.text : finalTypeSegment(base)) : undefined;
  }
  return undefined; // tuples, function types, wildcards — no root, claims nothing
}

/**
 * Local name → declared root type, from same-file vals, vars,
 * parameters and class parameters (#41). The map a member call's
 * receiver consults: if the declared type names no repo symbol, the
 * call resolves to some runtime object's method that is not ours to
 * claim.
 */
function collectTypeDecls(language: Language, tree: Tree): Map<string, string> {
  const decls = new Map<string, string>();
  for (const { captures } of new Query(language, TYPE_QUERY).matches(tree.rootNode)) {
    const type = captures.find((c) => c.name === 'type')?.node;
    const name = captures.find((c) => c.name === 'name')?.node;
    const root = type && rootTypeName(type);
    if (root && name) decls.set(name.text, root);
  }
  return decls;
}

/** Names of the file's top-level types — a receiver of one of these is same-file surface. */
function collectTopLevelTypeNames(language: Language, tree: Tree): Set<string> {
  const names = new Set<string>();
  for (const { captures } of new Query(language, QUERY).matches(tree.rootNode)) {
    const decl = captures.find((c) => c.name === 'decl')?.node;
    if (decl && TYPE_DEFS.has(decl.type) && isTopLevel(decl)) {
      const name = decl.childForFieldName('name')?.text;
      if (name) names.add(name);
    }
  }
  return names;
}

/**
 * Type names declared inside other types — nested. A member call on
 * such a receiver resolves to the nested type's own member, and
 * nested-type members are not symbols: claiming the name would land on
 * whichever top-level def happens to share it (#41 shape B).
 */
function collectNestedTypeNames(language: Language, tree: Tree): Set<string> {
  const names = new Set<string>();
  for (const { captures } of new Query(language, QUERY).matches(tree.rootNode)) {
    const decl = captures.find((c) => c.name === 'decl')?.node;
    if (decl && TYPE_DEFS.has(decl.type) && !isTopLevel(decl)) {
      const name = decl.childForFieldName('name')?.text;
      if (name) names.add(name);
    }
  }
  return names;
}

/** The file's package as a path (`demo.other` → `demo/other`), or undefined for the default package. */
function readPackagePath(language: Language, tree: Tree): string | undefined {
  for (const { captures } of new Query(language, PACKAGE_QUERY).matches(tree.rootNode)) {
    const name = captures.find((c) => c.name === 'package')?.node?.childForFieldName('name');
    if (name) return name.text.replace(/\./g, '/') || undefined;
  }
  return undefined;
}

/**
 * One import declaration → normalized bindings for the cascade. The
 * FQCN becomes a package-path suffix (`demo.other.Base` →
 * `demo/other/Base.scala`); a brace selector binds each plain name
 * (`demo.other.{Ifc, Thing}` → two bindings beside the prefix);
 * renames (`{Ifc => Local}`) and wildcards (`demo.wide._`, trailing
 * `._`) claim no name at all; an optional `_root_.` prefix is dropped.
 */
function importBindings(decl: SyntaxNode): [string, ImportBinding][] {
  const text = decl.text.replace(/^import\s+/, '').replace(/^_root_\./, '');
  if (decl.namedChildren.some((c) => c.type === 'namespace_wildcard')) return [];
  const selectors = decl.namedChildren.find((c) => c.type === 'namespace_selectors');
  if (selectors) {
    const prefix = text
      .slice(0, text.indexOf('{'))
      .replace(/\.$/, '')
      .replace(/\./g, '/');
    const bindings: [string, ImportBinding][] = [];
    for (const sel of selectors.namedChildren) {
      if (sel.type !== 'identifier') continue; // renamed selectors claim nothing
      const name = sel.text;
      bindings.push([name, { kind: 'named', imported: name, source: `${prefix}/${name}.scala` }]);
    }
    return bindings;
  }
  const segments = text.split('.');
  const name = segments.at(-1)!;
  return [[name, { kind: 'named', imported: name, source: `${segments.join('/')}.scala` }]];
}

/**
 * The calls pass. Bare calls, `new` and heritage go straight to the
 * shared accumulator. A member call reports only when its receiver's
 * type names a repo symbol (#41, the Java counterpart of #26) — a
 * method invoked on a library object shares its name with any repo def
 * that happens to be globally unique, and field-testing measured those
 * as the dominant false-edge shape:
 *
 * - `this` and a receiver declared with a same-file top-level type:
 *   claimed bare — same-file uniqueness resolves it;
 * - a receiver whose declared type (or an explicit type/object name)
 *   carries an import binding: claimed against that binding's source,
 *   so `resolveImport` settles repo-vs-external (`demo.other.Base`
 *   matches, `scala.collection.mutable.ListBuffer` does not);
 * - an explicit name with no import (same-package statics): claimed
 *   against the package-path form, which `resolveImport` settles by
 *   exact suffix — `demo/Peer.scala` hits, a bare unresolvable name
 *   never;
 * - everything else (chained calls, undeclared receivers whose name
 *   resolves nothing, nested types, operator calls) reports nothing —
 *   the missing-edge direction.
 */
function readCalls(
  language: Language,
  tree: Tree,
  imports: FileRefs['imports'],
  pkg: string | undefined,
): FileRefs['callers'] {
  const typeDecls = collectTypeDecls(language, tree);
  const topLevel = collectTopLevelTypeNames(language, tree);
  const nestedTypes = collectNestedTypeNames(language, tree);
  const refs = refCollector();

  /**
   * How a type name may be claimed: same-file types bare, nested types
   * never (their members are not symbols — shape B), imported types
   * against the binding's source (resolveImport settles repo vs
   * external), everything else the same-package form — the caller's own
   * package path when declared (`demo/Peer.scala` resolves across
   * source roots by unique suffix), `Name.scala` as the default-package
   * fallback (resolveImport settles by exact match).
   */
  function typeClaim(typeName: string): { bare?: boolean; source?: string; samePackage?: string } | undefined {
    if (nestedTypes.has(typeName)) return undefined;
    if (topLevel.has(typeName)) return { bare: true };
    const binding = imports[typeName];
    if (binding?.kind === 'named') return { source: binding.source };
    return { samePackage: pkg ? `${pkg}/${typeName}.scala` : `${typeName}.scala` };
  }

  /**
   * How a member call on this receiver may be claimed, per the rule
   * above; undefined when the receiver names nothing of ours. Scala
   * cannot distinguish an undeclared variable from an explicit
   * type/object name, so both go through the type claim — the
   * same-package form resolves only where a uniquely-named file backs
   * it.
   */
  function memberClaim(object: SyntaxNode): { bare?: boolean; source?: string; samePackage?: string } | undefined {
    if (object.type === 'identifier' && object.text === 'this') return { bare: true };
    if (object.type === 'identifier') {
      return typeClaim(typeDecls.get(object.text) ?? object.text);
    }
    return undefined; // a chained tail or a deeper path — no claim
  }

  for (const { captures } of new Query(language, REF_QUERY).matches(tree.rootNode)) {
    const invocation = captures.find((c) => c.name === 'invocation')?.node;
    if (invocation) {
      const member = captures.find((c) => c.name === 'member')?.node;
      const callee =
        member?.childForFieldName('field') ?? captures.find((c) => c.name === 'callee')?.node;
      const name = callee?.text;
      if (!callee || !name) continue;
      if (!member) {
        refs.note(callerOf(callee), name); // bare call
        continue;
      }
      const object = member.childForFieldName('value');
      const claim = object ? memberClaim(object) : undefined;
      if (!claim) continue;
      // an explicit import owns its name — a member claim never
      // overwrites it (the claimCollector policy, #26): overwriting
      // would point the bare call at the wrong module's symbol. The
      // call itself is still recorded — every caller that invokes the
      // name deserves the edge the claim resolves.
      if (!(name in imports)) {
        if (claim.source) imports[name] = { kind: 'named', imported: name, source: claim.source };
        else if (claim.samePackage)
          imports[name] = { kind: 'same-package', imported: name, source: claim.samePackage };
      }
      refs.note(callerOf(callee), name);
      continue;
    }
    const node =
      captures.find((c) => c.name === 'callee')?.node ??
      captures.find((c) => c.name === 'scoped')?.node;
    if (!node) continue;
    const name = rootTypeName(node);
    if (!name) continue;
    refs.note(callerOf(node), name);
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

export function createScalaExtractor(): Extractor {
  return {
    languageId: 'scala',
    extensions: ['.scala'],
    async extract(code, file) {
      const { language, tree } = await parseTree(code);
      if (!tree) return [];
      const query = new Query(language, QUERY);
      const comments = collectComments(language, tree, COMMENT_QUERY);
      const literals = collectLiterals(tree, LITERAL_TYPES);

      const records: SymbolRecord[] = [];
      for (const { captures } of query.matches(tree.rootNode)) {
        const decl = captures.find((c) => c.name === 'decl')?.node;
        const nameNode = captures.find((c) => c.name === 'name')?.node;
        if (!decl || !nameNode) continue;
        if (!isTopLevel(decl) && !isDefOfTopLevelType(decl)) continue;

        const name = code.slice(nameNode.startIndex, nameNode.endIndex);
        records.push(makeRecord(code, decl, name, file, comments, literals));
      }
      return records;
    },
    async extractRefs(code, file) {
      const { language, tree } = await parseTree(code);
      if (!tree) return noRefs();

      // prototype-less: `toString` and friends are ordinary Scala defs
      // here, and must stay plain keys (#21)
      const imports: FileRefs['imports'] = Object.create(null);
      for (const { captures } of new Query(language, IMPORT_QUERY).matches(tree.rootNode)) {
        const decl = captures.find((c) => c.name === 'import')?.node;
        if (decl) {
          for (const [name, binding] of importBindings(decl)) imports[name] = binding;
        }
      }

      const pkg = readPackagePath(language, tree);
      return { imports, callers: readCalls(language, tree, imports, pkg) };
    },
    resolveImport(_file, binding, index) {
      if (binding.kind !== 'named' && binding.kind !== 'same-package') return undefined;
      const { imported, source } = binding;
      if (binding.kind === 'same-package') {
        // a receiver-type claim whose type has no import: try the
        // package-path suffix first, then the bare file name — a repo
        // may lay one package across source roots (main/test, #41)
        for (const candidate of [source, path.posix.basename(source)]) {
          const matches = index.matching(candidate);
          if (matches.length === 1) {
            return index.at(matches[0])?.includes(imported)
              ? symbolId(matches[0], imported)
              : undefined;
          }
        }
        return undefined;
      }
      const matches = index.matching(source);
      if (matches.length !== 1) return undefined; // external, or ambiguous across package roots
      return index.at(matches[0])?.includes(imported) ? symbolId(matches[0], imported) : undefined;
    },
  };
}
