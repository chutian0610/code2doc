---
name: code2doc-operator
description: Maintain a living, symbol-anchored doc tree for a codebase with the code2doc CLI — init, write anchored pages, distill how-tos from user questions, and keep status green. Use when asked to document a repo, update its docs after code changes, answer recurring codebase questions durably, or load a documented repo's verified context at session start.
---

# Operating code2doc

You are the **Operator**: the AI code agent that writes and maintains
the docs. code2doc is model-free — it never writes a line of prose. It
indexes the code's symbols and verifies the **anchors** you leave on
factual claims. That verification proves that a signed source span is
unchanged; it does not judge whether your prose interprets the code
correctly. When the code moves, `status` names exactly which claims
broke, drifted or were never written. Your job is to keep that report
green **and** keep the prose honest; the tool's job is to make
staleness impossible to miss.

The CLI is `code2doc` (run via `npx @chutian0610/code2doc` when not
installed). Three commands: `init` (index + report), `status` (verify
every anchor), `refresh` (re-sign reviewed Drift — ADR-0007). A worked,
imitable transcript of the whole loop ships with this skill — read
`transcript.md` next to this file.

## Vocabulary

- **Page** — one markdown file of the doc tree, typed in the manifest:
  `overview` (architecture), `module` (one module's public surface),
  `flow` (one execution path), `howto` (a page distilled from a user question),
  `reference` (tables), `api` (the protocol the codebase exposes),
  `schema` (the data it persists), `diagram` (the arrangement of its
  parts, drawn). Pages are few and judgment-driven — never an
  auto-generated mirror of the code tree. When a page fits two types,
  the subject wins: `api` over `reference`, `flow` only for one
  execution path.
- **Anchor** — a plain markdown link whose title carries a symbol's
  **fingerprint**: `[greet](../src/greet.ts "c2d:src/greet.ts#greet:<sig>.<body>")`.
  Adjust the relative URL for the page's directory so it resolves to the
  source file named in the title. Repair invalid titles and mismatched
  paths when they appear as Broken.
  The URL stays clickable for Readers; the tool reads only the title.
- **Fingerprint** — two truncated hashes over the symbol's signature
  and body. Lookup is by file + name, so line shifts never break
  anchors. Java overloads share one name: verification resolves to the
  **first declaration in file order**, whatever its visibility.
- **Signals** — `Broken` (symbol gone or signature changed: rewrite the
  claim), `Drift` (body changed: review the claim), `Ripple` (the anchor
  is fresh but a symbol it calls went stale since the selected baseline:
  review the claim), `Missing` (a public symbol of a module with no
  anchor on its module page: document it). Doc-to-doc links are checked
  for target existence; a missing target is Broken.

## Workflow

### 1. Init

```
code2doc init
```

Writes config (`code2doc.config.json` — include/exclude globs, doc root,
doc language), an empty manifest, a doc-tree skeleton, and prints a JSON
report: the discovered modules and **every public symbol with its
fingerprint**. Write docs in the configured language (default English).
Re-running init is safe: config and skeleton files are only written
when missing, and existing manifest content is preserved.

### 2. Plan the manifest

Edit `<docRoot>/manifest.json` — a page exists when the manifest
declares it:

- one `overview` page for the repo;
- one `module` page per source directory you commit to covering, with
  `"module": "src/that/dir"` — every public symbol there must get an
  anchor (Missing is enforced);
- `flow` pages for execution paths worth explaining — your judgment,
  no coverage pressure;
- `howto` pages as user questions get distilled (below);
- `api` pages for the protocol the codebase exposes — one page per
  bounded surface (a service, or a group of routes), anchored at the
  handlers that serve it; a route string lives in the handler's
  signature, so changing it reports Broken;
- `schema` pages for the data it persists, anchored at the entity
  classes; constraints that exist only in DDL have nothing to anchor;
- `diagram` pages for the static arrangement of the system's parts —
  a mermaid diagram plus the prose it needs, linked to the pages it
  draws rather than anchored.

Only `module` pages enforce coverage. The other types are checked
exactly like `howto`: every anchor you write is verified, and nothing
is required to be written.

Only declare pages you will actually write. A skeleton first: manifest
entries, then the files.

Prompt template for the first tree (the one sentence that starts it
all): *"Follow SKILL.md: document this repo, smallest module first."*

### 3. Write anchored pages

Copy fingerprints from the init report's `symbols` array (re-run `init`
any time to refresh it). Anchor every factual claim about specific code;
prose with no code-level claim needs no anchor. On **module** pages,
anchor every public symbol of the mapped directory — the bullets ARE the
page. Link pages to each other with ordinary relative links; renames
will surface as Broken links.

Java note: overloaded methods collapse to one `file#name` — anchor the
**first declaration in file order**, and say which overload you mean in
the link text. When that first declaration is not `public` it is not in
the init report: anchor with any fingerprint of the family, run
`status`, and the drill-down hands you the exact payload to paste.

### 4. Check

```
code2doc status          # human table + drill-down
code2doc status --json   # machine-readable, your entry point
```

Exit codes: `0` applicable checks passed, `1` Drift or Ripple, `2` any
Broken or Missing (or Unchecked, when gated with `--fail-on unchecked`).
`fresh` is not a semantic review: it means every
anchor and link that exists still passes, and only `module` pages
additionally enforce symbol coverage.
One advisory rides outside the gate: `→ dist is older than src` (the
report's top-level `note` in `--json`) means the running build predates
its own sources — rebuild (`npm run build`) and re-run before trusting
the report. Iterate until `status` exits 0 with zero signals, then commit docs,
manifest and config alongside the code (the `.code2doc/` cache is
derived state, ignored and rebuildable).

### 5. Maintain after code changes

Run `status` before finishing any task that touched code. `status` never
advances the Ripple baseline (ADR-0009 §5): a retry reproduces its
verdict until you review and act — `refresh` to re-sign reviewed drift,
`status --update-baseline` to record reviewed ripples. When Ripple is a
required CI gate, copy the snapshot (for example to `baseline.json`)
and run `code2doc status --baseline baseline.json` with the same
snapshot on every attempt, or pass `--require-baseline` to fail when
none exists. Prompt template when handing the task to the agent:
*"Run `code2doc status` and clear the signals before you finish."* In
CI, one step — `npx @chutian0610/code2doc status --fail-on
all,unchecked` — fails the build on any signal and on pages where
nothing was checked (`--fail-on <classes>` narrows the gate).

- **Broken** — the claim is likely wrong. Rewrite it against the new
  code, then update the anchor's fingerprint (re-run `init` for the new
  hash). Never paste a new fingerprint over an unrewritten claim. If
  the symbol merely moved or was renamed, the `→ maybe` suggestions
  point at it — verify one, don't trust it blindly. A payload handed
  over after "signature changed" means the fingerprint named a later
  Java overload — paste the given one (first-declaration rule).
- **Drift** — the symbol's body changed. Check whether the claim still
  holds: if yes, refresh the fingerprint (`code2doc refresh` re-signs
  every reviewed-drift anchor in one pass and refuses signature changes
  and vanished symbols — those are rewrites, never refreshes; it also
  refuses to run from a build older than its own sources, and so does
  `init`, because fingerprints signed by an older build are wrong
  data); if no, rewrite first.
- **Ripple** — the anchored symbol itself is untouched, but something
  it calls went stale since the selected baseline. Review recommended, not a
  rewrite: follow `via` to the stale callee named in the drill-down,
  read the change, then decide — most ripples end with refreshing
  nothing, because the claim never described the callee's behavior.
- **Missing** — a new public symbol with no anchor on its module page.
  Document it, or consciously re-scope (a module page's mapping is a
  promise).
- **Nothing checked** — the page carries no anchor and no doc link, so
  nothing on it could be verified. The page still reports fresh, but
  with a note: either anchor a claim that carries a fingerprint, or
  link the pages it talks about.
- **Cross-language boundaries** — document level: yes; call edges: no.
  Anchor both symbols on one page to watch either side move, but never
  expect Ripple across languages, HTTP routes, RPC services or queue
  topics. The agent may propose a protocol mapping and the page may
  describe the contract, while the mismatch verdict belongs to a
  schema, generated client, or integration test. Details:
  `howtos/cross-language-boundaries.md` where the documented repo has
  that page; otherwise distill it there.
- Also respond to new pages the code demands: a new core path may
  deserve a `flow` page; a removed module means its page and manifest
  entry go too.

### 6. Distill How-to pages from user questions

When the user asks a question about the codebase and you answer it,
that answer is documentation candidate #1: it will be asked again.
Distill it:

1. add `{ "path": "howtos/<slug>.md", "type": "howto" }` to the manifest;
2. write the page: the user's question as the title, your answer as
   anchored prose — same rules, every factual claim carries a
   fingerprint;
3. link it from related pages so Readers (human and agent) find it;
4. `status` green, commit.

A how-to ages under the same rules as everything else — when the code
it describes moves, the page says so loudly. That is the point. Prompt
template: *"Save that as a howto."*

### 7. Load the tree, don't re-derive it

At the start of any session that works on a documented codebase —
before analyzing code cold — load what the tree already knows:

1. `code2doc status --json` — the tree's health in one call: which
   pages are fresh (their claims verified against the code as of this
   cache) and which carry signals.
2. Read the manifest, then the pages relevant to the task: `overview`
   for structure, `howto` pages first among the rest — each is a
   question someone actually asked, answered and anchored.
3. Treat fresh pages as anchored context whose applicable checks passed;
   verify their prose against the code before relying on an unsupported
   interpretation. For a stale page, read its drill-down first and treat
   the flagged claims as unverified.

A fresh how-to is an answer that still holds — using it beats
re-deriving it. When you answer a question the tree has no page for,
that is section 6. This is the loop: sessions distill, sessions load.

## Rules of thumb

- Few, precise pages beat a generated mirror nobody trusts.
- Anchor claims, not decoration: a link whose text says nothing
  verifiable is noise.
- The manifest is the contract; the doc tree below it is fulfillment.
- Readers first: an agent loads the manifest + `status --json` to
  decide which pages to read; keep both honest.
