# code2doc overview

code2doc is a model-free CLI that keeps an agent-maintained doc tree
honest. The tool never writes a line of documentation — an AI code agent
(the **Operator**) writes every page; code2doc indexes the code's symbols
and verifies the **anchors** the Operator leaves on every factual claim.
When the code moves, the anchors say so.

## Shape

Two commands, dispatched by `src/cli.ts`:

- [runInit](../src/commands/init.ts "c2d:src/commands/init.ts#runInit:b9a5aa6abd9d8b1c.b2b84407cd65a0a6") sets a repo up: config, an
  empty manifest, a doc-tree skeleton and a symbol index whose public
  symbols carry the fingerprints the Operator will anchor with.
- [runStatus](../src/commands/status.ts "c2d:src/commands/status.ts#runStatus:0741c9365da1f37f.7a13233d8e905d4b") is the product: it
  re-indexes the code, checks every declared page and reports
  **Broken**, **Drift**, **Ripple** and **Missing** with exit codes
  0/1/2.

The checking machinery lives in the [core module](modules/core.md):
[scan](../src/cache.ts "c2d:src/cache.ts#scan:44a4ee3dd8d89493.babdc695d56c8bc4") builds the symbol cache (file hashes gate
re-parses), [checkAnchor](../src/anchors.ts "c2d:src/anchors.ts#checkAnchor:51bc6998af2b719d.ac776751c213603f") compares an
anchor's fingerprint against the cache, and
[validateManifest](../src/manifest.ts "c2d:src/manifest.ts#validateManifest:41444e9a05a7d3f9.7e50a8e3f7aebf5c") guards the
declared page list — shape errors are tool failures, never signals.

Language extraction hides behind one interface:
[extractorForFile](../src/extractor/registry.ts "c2d:src/extractor/registry.ts#extractorForFile:205bcbf1cfc8f4e1.0e9002fba1ca087e") picks
an extractor by extension, and the core never branches on language
again. TS/JS, Java, Python, Rust and Scala ship their signals at parity —
see the
[extractor module](modules/extractor.md).

## Reading further

- Static surface, per module: [core](modules/core.md) ·
  [commands](modules/commands.md) · [extractor](modules/extractor.md)
- The whole arrangement at a glance: [how code2doc is put together](diagrams/architecture.md)
- Dynamic behavior: [the status check, step by step](flows/status-check.md)
- Practical: [add a new language extractor](howtos/add-a-language.md)
- Practical: [what can cross a language boundary](howtos/cross-language-boundaries.md)
