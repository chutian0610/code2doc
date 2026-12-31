# Extractor module (`src/extractor/`)

One language = one extractor behind a shared contract; the core never
branches on language. Every public export of `src/extractor/` is
anchored here (the **Missing** guarantee for this module).

## `types.ts` — the contract

[Extractor](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Extractor:a32f1f281dc2d9bc.b756b2a190b3a217") is the whole interface:
a language id, claimed file extensions, `extract` returning
[SymbolRecord](../../src/extractor/types.ts "c2d:src/extractor/types.ts#SymbolRecord:4f5ed6548ed7782a.8f90bfc603f10b33")s, and an
optional `extractRefs` returning
[FileRefs](../../src/extractor/types.ts "c2d:src/extractor/types.ts#FileRefs:cba8203c76dd5d9e.ee3156eadc52e758") and optional
`resolveImport` (ADR-0005) resolving one
[ImportBinding](../../src/extractor/types.ts "c2d:src/extractor/types.ts#ImportBinding:ab8318c09ae3877c.57e53b4492580214") — named or
default — against the [ImportIndex](../../src/extractor/types.ts "c2d:src/extractor/types.ts#ImportIndex:ccc678625a5e3764.80a9dff5027a6f04")
probe the core hands in. Both v2 languages implement both; a language
without them produces no edges and no Ripple. A record's stable
identity is its `file#name` key (the one spelling, [symbolId](../../src/extractor/types.ts "c2d:src/extractor/types.ts#symbolId:0d321a316e292098.013e6b2db515988d") —
cache-local rows never break an anchor on line shifts); its
[Fingerprint](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Fingerprint:0ea1cb3c50e1c4a4.4a6981ca169ddbb3") is the pair of
hashes anchors carry — signature and body — truncated to
[FINGERPRINT_HEX](../../src/extractor/types.ts "c2d:src/extractor/types.ts#FINGERPRINT_HEX:743557745bb3de75.69c2d3e780eec333") hex chars
each. [Visibility](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Visibility:75e723b0d2e1b720.02a8429a630d6c48") decides what
counts for the Missing signal.

- [SymbolKind](../../src/extractor/types.ts "c2d:src/extractor/types.ts#SymbolKind:f5d0046356a20352.00079c9ca669648d") — function / class / interface / type / enum / variable
- [Span](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Span:3178c8297160d652.8e01baff6396eec3") — a source region: UTF-8 byte offsets plus start row/col
- [symbolId](../../src/extractor/types.ts "c2d:src/extractor/types.ts#symbolId:0d321a316e292098.013e6b2db515988d") / [parseSymbolId](../../src/extractor/types.ts "c2d:src/extractor/types.ts#parseSymbolId:d55e55ad469d71fe.e786a3b485c5ed15") — the one spelling of a symbol's `file#name` identity key, used by anchors, edges and reports
- [FileRefs](../../src/extractor/types.ts "c2d:src/extractor/types.ts#FileRefs:cba8203c76dd5d9e.ee3156eadc52e758") — a file's call refs: import bindings plus caller → called names (ADR-0004)
- [noRefs](../../src/extractor/types.ts "c2d:src/extractor/types.ts#noRefs:90406e54aebd10fa.8a69304c6dfc9f13") — the empty ref table
- [collapseCallers](../../src/extractor/types.ts "c2d:src/extractor/types.ts#collapseCallers:87b6bbd2957e866c.9cd3aef92e6c2c61") — shared, deterministic caller-map normalization (Map in, prototype-less record out: caller names are arbitrary identifiers, and `toString`/`__proto__` must stay plain keys), also the baseline for languages without edge extraction
- [refCollector](../../src/extractor/types.ts "c2d:src/extractor/types.ts#refCollector:7af9d20572df3cca.c5374a63e1287a10") — the accumulator every extractor feeds (`note` during the walk, `finish` for the record); one home for the Map-in/prototype-less-out policy so adapters cannot drift on it again
- [claimCollector](../../src/extractor/types.ts "c2d:src/extractor/types.ts#claimCollector:bab926b94086ec69.391d6940962d4fdd") — the import-bindings-plus-namespace-probe accumulator member calls resolve through (#26); a member-call claim never overwrites an explicit from-import of the same name — the overwrite would point the bare call at the wrong module's symbol, so the member call yields instead

## `fingerprint.ts` — the parity machinery

Two extractors hashing the same text the same way make anchor
verification language-blind. [fingerprintOf](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#fingerprintOf:5bb0bb3d8699225d.7c9fa321d706384a")
builds each hash input by cutting [CommentRange](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#CommentRange:5495c57a5d55d259.b54bcfa4a5938265")s
at AST granularity, preserving [LiteralRange](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#LiteralRange:1a8fd47f40bb29f0.cdf0846a545e2175")
source text verbatim, and collapsing whitespace only outside literals —
comment-only and reflow edits stay fresh, while whitespace changes
inside strings still drift. Python also supplies its parsed block
structure so moving a statement between blocks changes the body
fingerprint even when its text stays the same.

Body fingerprints can also include a trivia-free
[astShape](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#astShape:f31a55cba9ac487f.8c51d7543cd4faa5").
This catches whitespace the grammar models semantically, such as a
TS/JS `return` whose operand moves to the next line, a callback inside
a default parameter, and TSX `jsx_text` whitespace that changes the
compiled children. The serializer walks with an explicit stack, so a
deeply nested expression cannot overflow the call stack.
[collectComments](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#collectComments:f449be6b93c12a65.d6862bf822077266")
gathers those ranges from a tree — the loop lives next to the cutting so
collection cannot drift between adapters, while the query text stays with
each language (TS speaks `comment`, Java `line_comment`/`block_comment`).
Likewise, [collectLiterals](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#collectLiterals:e810b9461b5b0e04.3ef35d71493f1a5d")
collects the language's outer literal nodes. [spanOf](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#spanOf:999a07146b37a9e7.0b303580243c43bc")
converts a tree-sitter node to a [Span](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Span:3178c8297160d652.8e01baff6396eec3").
converts a tree-sitter node to a [Span](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Span:3178c8297160d652.8e01baff6396eec3").

## `registry.ts` — dispatch by extension

[extractorForFile](../../src/extractor/registry.ts "c2d:src/extractor/registry.ts#extractorForFile:205bcbf1cfc8f4e1.0e9002fba1ca087e") maps a
file to its extractor by extension; [claimedExtensions](../../src/extractor/registry.ts "c2d:src/extractor/registry.ts#claimedExtensions:f7f712a28e5aa8f2.267ec285027f6f63")
exposes what they claim — the one source the core's default include
derives from (#30), so a new language's files land in the index without
touching config. The registry holds one shared,
stateless instance per language; adding a language is appending one
entry — see the [howto](../howtos/add-a-language.md).

## `ts.ts` and `java.ts` — the v1 languages

[createTsExtractor](../../src/extractor/ts.ts "c2d:src/extractor/ts.ts#createTsExtractor:897c7bab7910f380.bdc7b6c42f29de44") covers the
TS family on web-tree-sitter with the official grammar (`.tsx`/`.jsx`
use the tsx grammar, everything else typescript-as-superset). Top-level
declarations are the symbols — classes and abstract classes alike (a
distinct node type in the grammar, same class shape); `export` means
public. Its `extractRefs`
captures bare calls by name, `new` and
`extends`/`implements`, attributing each site to its enclosing top-level
function or variable (heritage to the class); function-as-value
references are a documented blind spot, and a member call is reported
only when its receiver chain bottoms out in a namespace import — then
as a named claim on that module's source (#26: methods are not symbols
here, and field-measured, every member-call name the global-uniqueness
step resolved was a false edge; Java, where methods are symbols, keeps
the old behavior). CommonJS `require`s become
claims like imports (#25): a destructured require yields named
bindings, a whole-module require a default one — the claimed name never
falls through, so requiring an external package that shares a name with
a repo symbol mints no false edge; relative sources resolve through the
same `resolveImport` machinery as ESM. A bare call shadowed by a
parameter of any function wrapping it reports nothing (#38) — at runtime
the call goes to the argument, and resolving it to the same-spelled
import would be a false edge; a nested arrow closing over the outer
parameter is checked layer by layer for the same reason.

[createJavaExtractor](../../src/extractor/java.ts "c2d:src/extractor/java.ts#createJavaExtractor:794c96c564860aec.4c8b228ee84e1cf2")
mirrors it on tree-sitter-java: top-level types plus their direct
methods (constructors excluded — their name is the class's and would
collide in `file#name` lookup); only `public` is public, with interface
members implicitly public per the language rule. Its `extractRefs`
captures bare calls, construction and heritage without conditions; a
member call reports only when its receiver's type names a repo symbol
(#41 — same-file top-level types bare, imported types against the FQCN,
other type names as a same-package claim settled by the package-path
suffix, falling back to the uniquely-named file when one package is
laid across source roots), because a method invoked on a JDK or library
object shares its name with whichever repo method happens to be globally
unique — field-measured at ~14% false on three real repos. Imports
normalize to package-path form (`demo/other/Base.java`), with wildcards
claiming no name; the imports table is the cascade's claim table —
member-call claims land beside the import-statement ones, and a claim
never overwrites an explicit import. Its `resolveImport` matches a
package path against indexed files by unique suffix — whatever the
package root — so external libraries resolve nothing. Blind spots this
buys: chained call tails (`a.b().c()`), receivers whose type is only
knowable through inheritance, and undeclared receivers that share no
name with an indexed file are not detected.

## `python.ts` — the third language

[createPythonExtractor](../../src/extractor/python.ts "c2d:src/extractor/python.ts#createPythonExtractor:d00c18b05bf88627.c24d77f241d51808")
mirrors the contract on tree-sitter-python: module-level `def`/`class`
targets plus UPPER_CASE assignments (the constants convention, kind:
variable) are the symbols — methods, nested defs, `if`-guarded blocks
and dunders never surface. Visibility follows the underscore convention
(leading underscore internal); `__all__`-driven visibility is a
documented blind spot. Decorators sit inside the signature span —
adding or removing one is an interface change — and only `#` line
comments are comments: a docstring is body, so editing one drifts a
claim instead of breaking it. A same-name redefinition is one record
per declaration, set-compared downstream under its name key (ADR-0006).
Its call refs attribute bare calls to the enclosing module-level def or
constant initializer; a member call reports a name only through a
namespace binding (`import greet`, then `greet.Greeter(...)` — the one
member-call shape a language without method symbols may report, #26).
Import resolution is Python's own (ADR-0005): dotted paths match by
unique suffix whatever the package root, a regular package
(`pkg/__init__.py`) shadows a same-named `pkg.py`, from-imports claim
symbol-first against the module with the submodule path held for member
calls, and relative dot forms resolve exactly against the file's own
directory. Blind spots, all documented: star imports and dynamic
imports claim nothing; decorator expressions and `super()` chains name
no caller; a dotted member chain deeper than one binding (`ns.deep.map()`)
stops; `import pkg.mod` binds the dotted name, so a sibling reached as
`pkg.sibling` stops too; a call shadowed by a parameter of its def
reports nothing, and a name rebound inside a def body is undetected —
both shapes call the runtime binding, not the claim.

## `rust.ts` — the fifth language

[createRustExtractor](../../src/extractor/rust.ts "c2d:src/extractor/rust.ts#createRustExtractor:4f39b5b8ceebfd44.2b1a77ba2c73eaf5") is the fifth
language, on tree-sitter-rust: crate-root `fn`, `struct`, `enum`,
`union`, `type` and `trait` items plus the direct methods of the file's
top-level `impl`s are the symbols; nested modules stay out. Plain `pub`
is public, while restricted `pub(...)` forms — `pub(crate)` included —
and unqualified items are internal; a trait method without a body parses
as a signature item, so it is not a symbol. `struct` and `union` surface
as `class`, `trait` as `interface`. Its `extractRefs` keeps the
missing-edge direction: bare calls, `self.method()`, same-file type
receivers and `impl Trait for X` heritage are reported; qualified calls
report only when the path is a bare identifier backed by an import or a
same-file type claim, so `Helper::helper_value()` resolves but deeper
paths do not. `use` bindings normalize to their last segment, with
brace lists expanded, renames and wildcards claiming nothing, and the
leading `crate::` dropped; `resolveImport` settles the result by unique
indexed-file suffix, so external crates resolve nothing. Blind spots
this buys: chained call tails, arbitrary receivers, aliases and
glob imports, and module-qualified calls beyond a bare path name.

## `scala.ts` — the fourth language

[createScalaExtractor](../../src/extractor/scala.ts "c2d:src/extractor/scala.ts#createScalaExtractor:2290463c4666ae30.3d41cfc78e06fbf2")
mirrors the contract on tree-sitter-scala: top-level objects, classes,
traits and type aliases plus Scala-3 top-level defs, and the direct defs
of top-level types — nested and local declarations stay out, and a def
without a body parses as `function_declaration` (a different node), so a
trait's abstract members are not symbols: there is no body to
fingerprint. Scala has no `public` keyword: everything is public unless
a `private`/`protected` modifier (scoped `private[demo]` and
`private[this]` included) marks it internal, while `sealed` restricts
extension, not access. Companions (`class X` + `object X` in one file)
and overloads are one record per declaration under the name key
(ADR-0006). Its `extractRefs` mirrors Java: bare calls and `new` without
conditions, `extends`/`with` heritage attributed to the top-level type,
template-body initializers (`val x = make()`) naming no caller, and a
member call reported only when its receiver's type names a repo symbol
(#41) — same-file top-level types bare, imported types against the
binding's source, other names as a same-package claim settled by the
package-path suffix. Infix operators are real method calls in Scala
(`a + b` is `a.+(b)`) yet report nothing: field use makes operator names
pure noise, and a missing edge is the tolerated direction, never a false
one (ADR-0004). Imports normalize to package-path form
(`demo/other/Base.scala`), brace selectors (`demo.other.{Ifc, Thing}`)
bind each plain name, and wildcards (`demo.wide._`) and renames
(`{Ifc => Local}`) claim nothing; an optional `_root_.` prefix is
dropped. One grammar quirk lives in the receiver-type query: the name
capture comes before the type capture, because the web-tree-sitter
compiler rejects a pattern whose second child carries another field spec
against this grammar — reversed, it compiles and matches identically.
Blind spots this buys: braced Scala-2 packages (`package demo { … }`)
sit under the package clause, not the compilation unit, so their
declarations are not indexed; chained call tails (`a.b().c()`),
receivers typed only by inference (`val x = new Base`), and top-level
`val`s are not detected.

Back to the [overview](../overview.md).
