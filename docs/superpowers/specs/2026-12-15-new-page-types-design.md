# Design: three more page types — api, schema, diagram

Date: 2026-12-15
Status: approved (grilled 2026-12-15)

## Intent and why

code2doc's doc tree uses four types today (overview / module / flow /
howto) and declares a fifth (`reference`). A codebase also needs views
that cut across modules: the API protocol it exposes, the data model it
stores, the architecture it assembles. Those views have nowhere to live
now — an Operator folds them into an overview or a howto, and a Reader
has no way to find them.

## Goals

- Three new declared page types: `api`, `schema`, `diagram`.
- Each carries the same checking policy as `howto`: anchors written on
  the page are verified, nothing else is required.
- The generated README and the Operator skill tell an Operator what
  each type is for.

## Non-goals

- No coverage enforcement for the new types (no Missing signal).
- No new anchor grammar. ADR-0003 stands; no file-level anchors.
- No new extractors (SQL, route symbols).
- No type-specific checks.

## Anti-goals

- Content the tool cannot read must not be declarable. `status` reads
  every page as utf8 markdown (`src/commands/status.ts:165`); a binary
  image declared as a page would parse to zero anchors and report fresh
  forever.
- A page that carries nothing checkable must not be reported as
  accurate. This is why the note in Decisions exists.

## Constraints

- The type decides exactly one thing: `module` triggers coverage and
  requires the `module` mapping (`src/commands/status.ts:203`). The new
  types add nothing to that logic.
- Anchors resolve to file plus symbol name. Route strings in decorators
  and annotations sit inside the signature span
  (`src/extractor/python.ts:112`, `src/extractor/java.ts:23`), so a
  route change on an anchored handler reports Broken.
- Link parsing is fence-blind: `parseMarkdownLinks` regex-scans the
  whole file (`src/anchors.ts:31`) and `parseDocLinks` does not skip
  code blocks (`src/links.ts:62`). A diagram node label shaped like
  `[text](url)` is parsed as a link. `A[runInit]` is safe,
  `A["[x](y)"]` is not.

## Approaches

1. **New type names, pages anchor code (chosen).** Three strings added
   to `PAGE_TYPES`; the status logic is untouched. API pages anchor
   handlers, schema pages anchor entity classes. Cost: a handful of
   lines plus test updates. Buys: the type is visible in `status` output
   and in the generated README, which is the Operator's writing hint.
2. **Directory convention only, no code change.** Pages stay `howto` or
   `reference`, separated by `apis/`, `schemas/`, `diagrams/`. Cheapest,
   but the TYPE column and the generated README cannot tell an Operator
   what these pages are.
3. **File-level anchors (rejected).** `c2d-file:<path>:<hash>` would let
   SQL DDL and OpenAPI yaml be anchored, but it reopens ADR-0003 to buy
   enforcement this design does not want.

Diagram pages are the one exception to "anchor code": their content is
structure whose source is the overview, so they link to doc pages
(checked for target existence) instead of anchoring symbols.

## Decisions

Settled in the grilling session:

- **Names**: `api`, `schema`, `diagram`. `schema` rather than `db`, so
  non-database data contracts fit.
- **Overlapping types**: the subject wins. A page with a subject-specific
  type uses it; `reference` is for lookup tables that belong to no
  subject; `flow` is for one execution path. A wrong type has no machine
  consequence.
- **Granularity**: the tool does not constrain it. An `api` page covers
  one bounded protocol surface (a service, or a group of resources), not
  one page per route.
- **Directories**: `apis/`, `schemas/`, `diagrams/`. A convention, not a
  rule; the tool reads only the manifest.
- **Diagram form**: markdown with a mermaid block, plus the prose and
  doc links it needs. Neither prose nor links are required; both are
  advised, and the doc links are checked.
- **Pages with nothing checkable**: no new state, no new exit code. A
  page with no anchor and no doc link reports fresh with a note. The
  rule applies to every type.
- **Docs to sync**: `skills/code2doc-operator/SKILL.md` (vocabulary,
  planning guidance, the note), `README.md` (type list),
  `code2doc/README.md` (the generated skeleton in the dogfood tree).
- **Dogfood**: add one `diagrams/architecture.md` to `code2doc/`. No
  `api` or `schema` page — code2doc exposes no HTTP protocol and stores
  no data, and inventing one would be fiction.
- **Tests**: the three types join the "no coverage requirement" case in
  `test/cli/coverage.test.ts`. The hand-written
  `test/fixtures/sample-docs` tree stays at five types.
- **ADR**: `docs/adr/0008-page-types-carry-no-coverage.md` records the
  coverage decision and the rejected alternatives.

## Left to the builder

- `src/manifest.ts:5` — extend `PAGE_TYPES`, update the "five page
  types" comment.
- `src/commands/init.ts` — three bullets in `SKELETON_README`, each
  saying what the type is for and that only anchors are checked.
- `src/commands/status.ts` — in `reportPage`, set `note` when a page has
  no anchor and no doc link; update the `note` field's doc comment.
- `test/manifest.test.ts` — the unknown-type error message lists the
  types.
- `test/cli/coverage.test.ts` — the new types join the "no coverage
  requirement" case.
- `skills/code2doc-operator/SKILL.md` — type list, planning guidance,
  the note.
- `README.md` — the type list.
- `code2doc/README.md` — the same list in the dogfood skeleton.
- `code2doc/manifest.json` + `code2doc/diagrams/architecture.md` — the
  dogfood diagram page.
- `code2doc/modules/core.md` — the claims "fixes the five types" and
  "one of the five types" are wrong after the change, and the
  `PAGE_TYPES` anchor goes stale. The suite guards the dogfood tree, so
  `npm test` fails until the claim is rewritten and the anchor
  re-signed.

Written during the design session: `CONTEXT.md` (the Page entry plus
the three new terms) and `docs/adr/0008-page-types-carry-no-coverage.md`.
