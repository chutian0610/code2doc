# What can cross a language boundary?

*Distilled from a user question: "If one repo has a JS front end and a
Java back end, do the different languages' docs connect?"*

Yes at the document level, no at the call-edge level. The index is one
repository-wide cache: [scan](../../src/cache.ts "c2d:src/cache.ts#scan:44a4ee3dd8d89493.54fe281716e5b76f")
routes every included file to an extractor and stores all symbols and
refs in one [CacheData](../../src/cache.ts "c2d:src/cache.ts#CacheData:6c70c27ba5ea23d1.6c70c27ba5ea23d1"),
while [parseAnchors](../../src/anchors.ts "c2d:src/anchors.ts#parseAnchors:f0531fdb78295467.43fd96a4cb258eb7")
and [checkAnchor](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchor:f32562f5b831fb30.021c2c52dc1e1724")
verify each `c2d:` payload by file and name, with no language predicate.
So one page may anchor a JavaScript client function and a Java endpoint
together, and either side moving is reported; the doc-to-doc link is
checked by [checkDocLink](../../src/links.ts "c2d:src/links.ts#checkDocLink:3f7eb5da9812d2ce.56906fe279fab0ed").

Call edges stop at the boundary. [resolveEdges](../../src/ripple.ts "c2d:src/ripple.ts#resolveEdges:13b5e4b33c6eaa21.759b18a3111a605a")
is deliberately name-level, and after same-file uniqueness it filters
global candidates to the caller's own extractor's `languageId`; a bare
name never crosses languages, because that resolution would be exactly
the false edge ADR-0004 forbids. Cross-language protocols therefore
generate no Ripple: `fetch('/api/greet')` is a string to the extractor,
and an HTTP route annotation names no code symbol. No previous status
cache is also ripple-silent under [changedSince](../../src/ripple.ts "c2d:src/ripple.ts#changedSince:d871e26c5986a3b2.ff5de7d8e66e5d60").

## Capability boundary

| Relationship | Support | How to write it |
| ------------ | ------- | --------------- |
| One-page claims on both sides | yes | anchor both symbols on the same flow or how-to page |
| Ordinary documentation cross-reference | yes | use an ordinary relative link between pages |
| Runtime protocol linkage (HTTP, RPC, queues) | no automatic edge | state the endpoint, method and payload in prose; verify the contract with integration or generated types |
| Same-name symbols across languages | no edge | the resolver yields nothing rather than inventing an edge |

## How you notice a missing mapping

You usually will not, from code2doc alone — and that is deliberate.
An unresolved cross-language call is a silent missing edge, not a
signal: after [resolveEdges](../../src/ripple.ts "c2d:src/ripple.ts#resolveEdges:13b5e4b33c6eaa21.759b18a3111a605a")
filters out the other language, it adds no edge rather than reporting
one. The same is true for a protocol mismatch. If `fetch('/api/greet')`
becomes `fetch('/api/greeting')` while the Java route stays unchanged,
both sides' anchors remain fresh under [checkAnchor](../../src/anchors.ts "c2d:src/anchors.ts#checkAnchor:f32562f5b831fb30.021c2c52dc1e1724"):
the route literal is body text on one side, and the annotation may not
move the anchored method's signature or body hash at all. code2doc
answers "did either anchored symbol move?", never "do these two
anchors still agree?".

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
pages as one [Manifest](../../src/manifest.ts "c2d:src/manifest.ts#Manifest:db148829ec38deef.db148829ec38deef"),
[loadManifest](../../src/manifest.ts "c2d:src/manifest.ts#loadManifest:f2c94c8f5ae0433c.bc1af986463367bc")
loads it and [saveManifest](../../src/manifest.ts "c2d:src/manifest.ts#saveManifest:e31c973b403e6e15.ff39d0d9804bea82")
preserves Operator content, so both language trees live in the same
verified tree. What this does not buy is route or payload checking:
if the JavaScript route literal changes while the Java annotation does
not, both anchors stay fresh, so the mismatch must be caught by a
cross-boundary test, a shared schema, or generated client types.

Do not imply a static edge between the two anchors. The sentence "the
client calls `submitGreet`, which reaches `GreetController.greet`"
describes a protocol path, not a resolved edge — say "reaches" rather
than "calls", and put the route and payload beside it. A future protocol
extractor could add real edges only with its own facts about routes and
payloads; until then, ordinary prose plus anchors is the honest shape.

Back to the [overview](../overview.md).
