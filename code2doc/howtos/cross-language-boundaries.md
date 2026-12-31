# What can cross a language boundary?

*Distilled from a user question: "If one repo has a JS front end and a
Java back end, do the different languages' docs connect?"*

Yes at the document level, no at the call-edge level. The index is one
repository-wide cache: [scan](../../src/cache.ts "c2d:src/cache.ts#scan:44a4ee3dd8d89493.babdc695d56c8bc4")
routes every included file to an extractor and stores all symbols and
refs in one [CacheData](../../src/cache.ts "c2d:src/cache.ts#CacheData:9f258d177cf06224.ef10cbcb27d24283"),
while [parseAnchors](../../src/anchors.ts "c2d:src/anchors.ts#parseAnchors:f0531fdb78295467.46d9d2ae687d6882")
and [checkAnchor](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchor:51bc6998af2b719d.ac776751c213603f")
verify each `c2d:` payload by file and name, with no language predicate.
So one page may anchor a JavaScript client function and a Java endpoint
together, and either side moving is reported; the doc-to-doc link is
checked by [checkDocLink](../../src/links.ts "c2d:src/links.ts#checkDocLink:3f7eb5da9812d2ce.e890b362cb461bca").

Call edges stop at the boundary. [resolveEdges](../../src/ripple.ts "c2d:src/ripple.ts#resolveEdges:13b5e4b33c6eaa21.685aec40829020b6")
is deliberately name-level, and after same-file uniqueness it filters
global candidates to the caller's own extractor's `languageId`; a bare
name never crosses languages, because that resolution would be exactly
the false edge ADR-0004 forbids. Cross-language protocols therefore
generate no Ripple: `fetch('/api/greet')` is a string to the extractor,
and an HTTP route annotation names no code symbol. No snapshot on disk
cache is also ripple-silent under [changedSince](../../src/ripple.ts "c2d:src/ripple.ts#changedSince:d871e26c5986a3b2.e3b9b6d02d4d8a25").

## Capability boundary

| Relationship | Support | How to write it |
| ------------ | ------- | --------------- |
| One-page claims on both sides | yes | anchor both symbols on the same flow or how-to page |
| Ordinary documentation cross-reference | yes | use an ordinary relative link between pages |
| Runtime protocol linkage (HTTP, RPC, queues) | no automatic edge | state the endpoint, method and payload in prose; verify the contract with integration or generated types |
| Same-name symbols across languages | no edge | the resolver yields nothing rather than inventing an edge |

## What status reports for a route change

Suppose a page anchors both the TypeScript client function and the Java
endpoint. Changing `fetch('/api/greet')` to `fetch('/api/greeting')`
inside the client function changes its body fingerprint. If the Java
endpoint stays unchanged, `status` reports these two anchor states.

| Anchor | State |
| --- | --- |
| `src/client.ts#greet` | `drift` |
| `src/Endpoint.java#greet` | `fresh` |

The client Drift comes from its own body edit. Each fingerprint is
checked independently, and the HTTP connection produces no Ripple.
To check whether both sides still agree on the route and payload, use
a contract check that reads or exercises both sides.

## Make the agreement observable

Move the shared contract out of prose and into one checked artifact,
then let its own gate catch the mismatch:

- **A shared schema**: define routes, requests and responses once as
  OpenAPI or JSON Schema; both sides consume it, and a route or shape
  change fails schema validation.
- **A generated client**: generate the front-end types or client from
  the back-end contract; regeneration turns a mismatch into a compile
  or typecheck failure.
- **One cross-boundary test**: call the front-end route constant and
  the back-end handler in the same test, so the pair is exercised
  together on every run.

Then anchor the schema object, generated type, or test on the same
boundary page beside the two code symbols. code2doc will detect edits
to that new artifact; the test or schema gate detects the disagreement
itself.

## Where an agent fits

An agent can sit in front of those deterministic gates as the mapper
and reviewer, not as the gate itself. It can find route literals, API
clients, controller annotations, RPC services and queue topics, use the
indexed symbols to propose a frontend/backend mapping, and review a PR
for a change that touched only one side. code2doc stays model-free: it
verifies the anchors, while the agent writes and maintains the mapping
proposal outside the CLI.

A useful shape is one reviewable protocol map per boundary, with each
entry carrying the frontend symbol, backend symbol, route or topic,
method, evidence locations and a confidence level. The agent proposes
and updates that map; a script or test then reads the current code and
decides whether each agreed pair still matches. Keep the map in review,
but anchor the deterministic artifact — the schema, generated type, or
cross-boundary test — so code2doc watches the thing that actually fails.

## Recommended practice

Make one cross-boundary page per protocol or journey. Put the front-end
symbol first, the back-end symbol second, and describe the contract
between them. Use the two module pages for each side's full public
surface and link them to the boundary page. The manifest declares both
pages as one [Manifest](../../src/manifest.ts "c2d:src/manifest.ts#Manifest:db148829ec38deef.34a2ea03a6300f1e"),
[loadManifest](../../src/manifest.ts "c2d:src/manifest.ts#loadManifest:f2c94c8f5ae0433c.ea31d39602a3a1a5")
loads it and [saveManifest](../../src/manifest.ts "c2d:src/manifest.ts#saveManifest:e31c973b403e6e15.bf6e71fdf963b1a2")
preserves Operator content, so both language trees live in the same
verified tree. Use a cross-boundary test, a shared schema, or generated
client types to check whether the two implementations agree.

Do not imply a static edge between the two anchors. The sentence "the
client calls `submitGreet`, which reaches `GreetController.greet`"
describes a protocol path, not a resolved edge — say "reaches" rather
than "calls", and put the route and payload beside it. A future protocol
extractor could add real edges only with its own facts about routes and
payloads; until then, ordinary prose plus anchors is the honest shape.

Back to the [overview](../overview.md).
