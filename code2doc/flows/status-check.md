# The status check, step by step

What happens between `code2doc status` and the exit code — one pass,
anchored along the path it walks. (The same pipeline runs with `--json`;
only the printing differs.)

1. **Load config.** [runStatus](../../src/commands/status.ts "c2d:src/commands/status.ts#runStatus:0741c9365da1f37f.516aba84883bee22")
   starts in [loadConfig](../../src/config.ts "c2d:src/config.ts#loadConfig:87899fbd6eb20c86.ad09ae85936e95aa"); no config file is
   a tool failure ("run `code2doc init` first"), never a signal.

2. **Refresh the index.** [scan](../../src/cache.ts "c2d:src/cache.ts#scan:44a4ee3dd8d89493.babdc695d56c8bc4") globs the
   config's scope and parses every file whose content hash differs from
   what [loadCache](../../src/cache.ts "c2d:src/cache.ts#loadCache:d199be599b896a44.86b07a703f870de8") had — unchanged files keep
   their cached symbols, so a fresh clone and a warm one reach the same
   state. [currentCache](../../src/commands/common.ts "c2d:src/commands/common.ts#currentCache:38e0eac69559bc5c.99fb3359b3b8fae4")
   runs that scan with `persist: false`, so an ordinary `status` keeps the
   rebuilt cache in memory and never advances its own Ripple baseline.
   Within `status`, only `--update-baseline` calls
   [saveCache](../../src/cache.ts "c2d:src/cache.ts#saveCache:5f6e581b2336294e.817163c01da508ef")
   after printing the report; the cache is derived state, safe to delete
   and rebuild.

3. **Validate the manifest.** [loadManifest](../../src/manifest.ts "c2d:src/manifest.ts#loadManifest:f2c94c8f5ae0433c.ea31d39602a3a1a5")
   plus [validateManifest](../../src/manifest.ts "c2d:src/manifest.ts#validateManifest:41444e9a05a7d3f9.7e50a8e3f7aebf5c"): an
   unknown page type or a module page without a `module` mapping is a
   shape error and fails the tool, naming the offender — the manifest is
   Operator-written repo content, not something to soft-report.

4. **Check each declared page.** For every entry:
   [parseAnchors](../../src/anchors.ts "c2d:src/anchors.ts#parseAnchors:f0531fdb78295467.46d9d2ae687d6882") lifts the `c2d:` titles
   out of the page's links and [checkAnchorLink](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchorLink:da694ae9fc54c119.26266062bccbf988")
   resolves each against the index. Invalid titles, mismatched local paths,
   vanished symbols and changed signatures report Broken. Body changes
   report Drift. An anchor
   that is itself fresh is then checked for **Ripple** (ADR-0004):
   [resolveEdges](../../src/ripple.ts "c2d:src/ripple.ts#resolveEdges:13b5e4b33c6eaa21.685aec40829020b6") builds the call graph
   from the *previous* cache (the graph as of the last snapshot, so a
   deleted callee still ripples its caller),
   [changedSince](../../src/ripple.ts "c2d:src/ripple.ts#changedSince:d871e26c5986a3b2.e3b9b6d02d4d8a25") diffs the two caches,
   and [ripplesUnder](../../src/ripple.ts "c2d:src/ripple.ts#ripplesUnder:7101e46f70922035.3c3e8883d86900d6") walks the change
   set backwards over caller edges, so a ripple reaches any depth and
   names each stale callee with `via` and `depth`. No previous cache —
   fresh clone or foreign version — means no baseline and a
   ripple-silent run.
   [parseDocLinks](../../src/links.ts "c2d:src/links.ts#parseDocLinks:8ad41bf389fb761a.e0b1fc2579f93873") resolves the remaining
   in-tree links and [checkDocLink](../../src/links.ts "c2d:src/links.ts#checkDocLink:3f7eb5da9812d2ce.e890b362cb461bca") tests
   target existence — a renamed page leaves Broken links behind. A
   **module** page is additionally audited for public exports of its
   mapped directory with no anchor on the page (Missing), and a mapping
   to an unindexed directory is reported Broken rather than silently
   fresh. A page carrying neither an anchor nor a doc link had nothing
   checked on it: it still reports fresh, but carries a note saying so,
   and `--fail-on unchecked` tiers it for CI (ADR-0009 §4). A page's
   own state is the worst of all of the above.

5. **Report and gate.** The table shows every page's state; details
   drill into each stale anchor (rippled ones naming the callee), broken
   link and missing symbol with reasons.
   [staleBuildNote](../../src/commands/common.ts "c2d:src/commands/common.ts#staleBuildNote:7bd4d8226fed3487.d1e83631a3bd6ab7") rides outside
   the gate: a build older than its own sources adds `→ dist is older
   than src` to the report — a report from an extractor that is not the
   code it reads like is advice to rebuild first, never a state. Exit
   code: **0** all accurate, **1** Drift or Ripple, **2** any Broken,
   Missing or (opt-in) Unchecked — automation gates on severity, humans
   read the table. The summary counts findings per class (ADR-0009): a
   Drift hidden under a Broken page still shows in the counts, and
   `checks` reports how many anchors, links and pages were verified.

The inputs to this flow come from [init](../modules/commands.md); the
machinery is the [core module](../modules/core.md).
