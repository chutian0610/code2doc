# Core module (`src/`)

The checking machinery: config, manifest, symbol cache, anchor and
doc-link verification, call edges, path helpers. `src/cli.ts` lives here too but
exports nothing — it only dispatches to the
[commands](commands.md). Everything below is anchored; this page also
carries the **Missing** guarantee — every public export of `src/` has an
anchor here.

## `anchors.ts` — claims and their verification

An anchor is a plain markdown link whose title carries the whole machine
payload (`c2d:<file>#<name>:<signature>.<body>`); the URL stays a
clickable link for Readers. [parseMarkdownLinks](../../src/anchors.ts "c2d:src/anchors.ts#parseMarkdownLinks:505bf6e77f55f3ce.0ab63a6fe268cc47")
finds every inline link, [parseAnchorTitle](../../src/anchors.ts "c2d:src/anchors.ts#parseAnchorTitle:5d028983559eeac4.ac5f4533421879c3")
decodes `c2d:` titles, and [parseAnchors](../../src/anchors.ts "c2d:src/anchors.ts#parseAnchors:f0531fdb78295467.46d9d2ae687d6882")
keeps every link with such a title, including malformed ones.
[checkAnchorLink](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchorLink:da694ae9fc54c119.26266062bccbf988")
reports malformed titles and local URLs that point outside the named source file.
Fingerprint verification uses
[checkAnchor](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchor:51bc6998af2b719d.ac776751c213603f"): lookup by file + name only
(cache-local rows never break on line shifts), then signature mismatch →
broken — with an advisory note naming the first declaration's payload when
the written fingerprint matched a later Java overload (ADR-0006) —,
body mismatch → drift, match → fresh. A vanished symbol gets
advisory rename candidates from
[renameCandidates](../../src/anchors.ts "c2d:src/anchors.ts#renameCandidates:07d1106ea742bff8.52c9199690dc1298"):
the ladder itself is
[worse](../../src/anchors.ts "c2d:src/anchors.ts#worse:418fa878d36b4a46.077e83934efb510f")
defined once, and
[anchorVerdict](../../src/anchors.ts "c2d:src/anchors.ts#anchorVerdict:e22e68f788212727.cc8c105a9ae8c4ea")
pairs each state with its reason as one typed fact (ripple only when
the check itself is fresh). A vanished symbol gets advisory rename
candidates: a signature-exact match elsewhere (a pure move), a same-name symbol, or
an unchanged body (a pure rename — the signature carries the name, so
it necessarily changed); ≤3, never a state or an exit code.

- [Anchor](../../src/anchors.ts "c2d:src/anchors.ts#Anchor:7948000bf36d036d.885cd8cc2c768fd9") — target, title, title offset, line and decoded payload when valid
- [MarkdownLink](../../src/anchors.ts "c2d:src/anchors.ts#MarkdownLink:fee11f2a62aa8a8f.7732eb5207764e18") — any inline link, title optional
- [AnchorPayload](../../src/anchors.ts "c2d:src/anchors.ts#AnchorPayload:1cedc1ad744641e2.250caf388b082b05") — the `c2d:` payload without the link around it
- [AnchorState](../../src/anchors.ts "c2d:src/anchors.ts#AnchorState:747d5b298d95e83f.5c4a85b337b01f93") — `fresh | drift | ripple | broken`, also the page-state ladder
- [AnchorReason](../../src/anchors.ts "c2d:src/anchors.ts#AnchorReason:b74fb744af8e317e.768aba168a8dcb2e") — why the symbol, title, source path or callee was flagged
- [AnchorCheck](../../src/anchors.ts "c2d:src/anchors.ts#AnchorCheck:46f19f10b2c96cdf.4d76e720f8e569e1") — one check's state plus reason, plus an advisory note when the payload named a later overload (ADR-0006)
- [AnchorVerdict](../../src/anchors.ts "c2d:src/anchors.ts#AnchorVerdict:0467e0ff2cd7e84f.99c4d641b9f2fd9c") — state and reason as one typed fact

## `cache.ts` — derived state, rebuildable at any time

[CacheData](../../src/cache.ts "c2d:src/cache.ts#CacheData:9f258d177cf06224.ef10cbcb27d24283") is the whole cache: per-file
content hash plus extracted symbols plus call refs, version-gated so a
foreign algorithm triggers a rebuild. Version 15 includes trivia-free AST
body shapes, callable bodies nested in signatures, and TSX text whitespace
alongside the literal text preserved verbatim.
[scan](../../src/cache.ts "c2d:src/cache.ts#scan:44a4ee3dd8d89493.babdc695d56c8bc4") globs the config's include/exclude, routes
each file to its extractor and reuses cached symbols and refs whenever
[fileHash](../../src/cache.ts "c2d:src/cache.ts#fileHash:7b8e31f77c8bcd72.0ce3b09a83d99ae1") matches (ADR-0002: file-level
detection, symbol-level semantics); an extraction failure rethrows
naming the file — loud, never skipped (#23). [loadCache](../../src/cache.ts "c2d:src/cache.ts#loadCache:d199be599b896a44.86b07a703f870de8")
and [saveCache](../../src/cache.ts "c2d:src/cache.ts#saveCache:5f6e581b2336294e.817163c01da508ef") persist it under the ignored
`.code2doc/`; [loadCacheFile](../../src/cache.ts "c2d:src/cache.ts#loadCacheFile:72cb6faeb486d0be.87382be6204e387e")
loads an explicit reusable Ripple baseline, and
[allSymbols](../../src/cache.ts "c2d:src/cache.ts#allSymbols:d6217b9524e24d42.04504ded248696cf") flattens it for
coverage checks.

## `ripple.ts` — call edges and the cache baseline

[resolveEdges](../../src/ripple.ts "c2d:src/ripple.ts#resolveEdges:13b5e4b33c6eaa21.685aec40829020b6") runs the ADR-0004
disambiguation cascade over the cached call refs — import resolution →
same-file uniqueness → global-name uniqueness → no edge — where import
resolution dispatches to the file's extractor (ADR-0005: the core knows
no specifier forms), a name claimed by an import never falls through,
and an ambiguous name yields nothing (a missing edge is tolerated, a
false edge never is).
[changedSince](../../src/ripple.ts "c2d:src/ripple.ts#changedSince:d871e26c5986a3b2.e3b9b6d02d4d8a25") diffs the selected
baseline snapshot into the changed set (gone or signature moved → broken,
body moved → drift; additions are not changes), with a key that carries
several declarations — Java overloads — compared as a whole set so an
unedited pair of overloads never reads as a change (ADR-0006), and
[ripplesUnder](../../src/ripple.ts "c2d:src/ripple.ts#ripplesUnder:7101e46f70922035.3c3e8883d86900d6") propagates it:
reverse single-source reachability from each changed symbol over caller
edges, keeping the shortest path — `via` is the reached symbol's own
callee on it, `depth` its length — so closure cost scales with the
change set, not the anchor count. The pairing itself is one module,
[buildBaseline](../../src/ripple.ts "c2d:src/ripple.ts#buildBaseline:3917156f1257b61e.0c3efa7ac05474b9"):
edges from the selected baseline, the diff against the current cache — a
callee deleted since that snapshot still ripples its caller — behind
the single-method [Baseline](../../src/ripple.ts "c2d:src/ripple.ts#Baseline:e5b8deaa90f7a60a.48148243affeb9be")
interface the status pass queries.

- [EdgeMap](../../src/ripple.ts "c2d:src/ripple.ts#EdgeMap:8780aa0d09f93d18.8e7c504a1207fac2") — resolved caller → callee keys, both `file#name`
- [ChangeState](../../src/ripple.ts "c2d:src/ripple.ts#ChangeState:115eb126e3e7312d.fe9854bdd3b389b1") — `broken | drift`, how a callee moved
- [ChangeMap](../../src/ripple.ts "c2d:src/ripple.ts#ChangeMap:a258baa5e9299fa2.f3924390f6f1654e") — symbols that moved since the selected snapshot
- [Ripple](../../src/ripple.ts "c2d:src/ripple.ts#Ripple:4ed595692d938751.802e732f4454e0d7") — one stale callee with its propagation path (`via`, `depth`)

## `config.ts` — one file, whole scope

[Code2docConfig](../../src/config.ts "c2d:src/config.ts#Code2docConfig:6273b87446a35359.ba457ee8e1529fa0") holds include/exclude
globs, doc root and doc language; [loadConfig](../../src/config.ts "c2d:src/config.ts#loadConfig:87899fbd6eb20c86.ad09ae85936e95aa")
fills gaps from [defaultConfig](../../src/config.ts "c2d:src/config.ts#defaultConfig:800dfddfa27602a2.a712b62277f47762") and
[saveConfig](../../src/config.ts "c2d:src/config.ts#saveConfig:7167d8c756ff0d9b.48364be575acf269") writes
[CONFIG_FILE](../../src/config.ts "c2d:src/config.ts#CONFIG_FILE:eed85beddc3696fd.85678319e450c9ec") (`code2doc.config.json`).
[CACHE_DIR](../../src/config.ts "c2d:src/config.ts#CACHE_DIR:8c412effebaf70c9.81424e7b790c1cb3") and
[CACHE_FILE](../../src/config.ts "c2d:src/config.ts#CACHE_FILE:18751b3783cb068d.b1a0f354d889cc5e") name the derived-state
location; [configPath](../../src/config.ts "c2d:src/config.ts#configPath:15f51c8f8224248b.1bcf2607de1c3c57") resolves it against
a repo root.

## `links.ts` — doc-to-doc links

Ordinary markdown links between pages are checked for target existence
only — never semantics. [parseDocLinks](../../src/links.ts "c2d:src/links.ts#parseDocLinks:8ad41bf389fb761a.e0b1fc2579f93873")
resolves a page's links the way a renderer would (relative to the page's
real directory, skipping externals, same-page fragments, images and
anchors); [checkDocLink](../../src/links.ts "c2d:src/links.ts#checkDocLink:3f7eb5da9812d2ce.e890b362cb461bca") is the existence
test. A missing target is Broken, like any stale claim.

- [DocLink](../../src/links.ts "c2d:src/links.ts#DocLink:41f218fe30f73807.a274fbce5f0cf511") — one resolved in-tree link: target as written, resolved path, line
- [LinkState](../../src/links.ts "c2d:src/links.ts#LinkState:674dc3bbb5127167.e62c366a766f2d87") — `fresh | broken`
- [LinkReason](../../src/links.ts "c2d:src/links.ts#LinkReason:a6d8e5b37da287d4.d6bc485ea381517c") — `''` / `doc link target missing`
- [LinkCheck](../../src/links.ts "c2d:src/links.ts#LinkCheck:f0f3a76dd8b67e62.0b791cc2de4e31c8") — state plus reason

## `manifest.ts` — the declared tree

A page exists because the manifest declares it, not because a file
happens to sit in the doc root. [PAGE_TYPES](../../src/manifest.ts "c2d:src/manifest.ts#PAGE_TYPES:7d3e43c21f9576da.a8f623ae3c9cc551")
fixes the eight types (overview / module / flow / howto / reference / api /
schema / diagram); the type decides whether anchor coverage is enforced,
and only **module** pages map a source directory via
[PageEntry](../../src/manifest.ts "c2d:src/manifest.ts#PageEntry:dce3b3f26da0d481.3bafa49a4647c4f8").
[validateManifest](../../src/manifest.ts "c2d:src/manifest.ts#validateManifest:41444e9a05a7d3f9.7e50a8e3f7aebf5c") makes shape
violations tool failures that name the offender.
[requireManifest](../../src/manifest.ts "c2d:src/manifest.ts#requireManifest:d00d39a34d4aaaf4.279780a90a96228d")
treats a lost manifest as the same kind of tool failure, while an
explicitly empty page list remains valid.
[manifestPath](../../src/manifest.ts "c2d:src/manifest.ts#manifestPath:50b4047191f461b9.98997a2c0b474a89"),
[loadManifest](../../src/manifest.ts "c2d:src/manifest.ts#loadManifest:f2c94c8f5ae0433c.ea31d39602a3a1a5"),
[saveManifest](../../src/manifest.ts "c2d:src/manifest.ts#saveManifest:e31c973b403e6e15.bf6e71fdf963b1a2") and
[emptyManifest](../../src/manifest.ts "c2d:src/manifest.ts#emptyManifest:c785f7561d33954b.bd14659551687b33") are the persistence
plumbing.

- [PageType](../../src/manifest.ts "c2d:src/manifest.ts#PageType:a63e12aca57f45e4.3cd4533f984dd8e3") — one of the eight types
- [Manifest](../../src/manifest.ts "c2d:src/manifest.ts#Manifest:db148829ec38deef.34a2ea03a6300f1e") — the page list Operators plan and evolve

## `paths.ts` — repo-relative hygiene

Repo-internal paths are stored with forward slashes everywhere:
[toPosix](../../src/paths.ts "c2d:src/paths.ts#toPosix:c71ae791332449ff.b488e5475944c163") normalizes platform separators,
[dirOf](../../src/paths.ts "c2d:src/paths.ts#dirOf:c9a93759d689b124.51b309ca4d658841") yields a file's directory (`.` for
root-level files) and [normalizeModuleDir](../../src/paths.ts "c2d:src/paths.ts#normalizeModuleDir:e2ac2b33ce305d3d.4256846a523edb3a")
canonicalizes a manifest `module` value (no `./` prefix, no trailing
`/`).

Back to the [overview](../overview.md).
