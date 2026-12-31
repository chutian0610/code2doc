# code2doc

Living documentation for codebases, kept by AI code agents.

[![test](https://img.shields.io/github/actions/workflow/status/chutian0610/code2doc/test.yml?branch=main&label=test)](https://github.com/chutian0610/code2doc/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@chutian0610/code2doc.svg)](https://www.npmjs.com/package/@chutian0610/code2doc)
[![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://www.npmjs.com/package/@chutian0610/code2doc)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**code2doc** is a model-free CLI: an AI code agent maintains a small, typed
doc tree for a codebase, and the tool guarantees that every anchored code
claim stays traceable to the source span it signed. A fresh page means its
applicable checks passed; prose correctness and completeness are separate
concerns — only `module` pages enforce symbol coverage.
Works with any coding agent.

## Quick start

Requires Node 20+.

```
npx @chutian0610/code2doc init      # config + manifest + skeleton + symbol fingerprints
# … the agent writes pages, anchoring claims with those fingerprints …
npx @chutian0610/code2doc status    # freshness table for humans
npx @chutian0610/code2doc status --json   # machine report for agents
```

After any code change, the agent re-runs `status`: Broken claims get
rewritten, Drift reviewed, new public symbols documented. The wiring that
makes this automatic — skill install, the standing rule, questions
distilled into howto pages — is one section down: [With an AI
agent](#with-an-ai-agent).

## Supported languages

| Language         | Extensions                 |
| ---------------- | -------------------------- |
| TypeScript / TSX | `.ts` `.tsx`               |
| JavaScript / JSX | `.js` `.jsx` `.mjs` `.cjs` |
| Java             | `.java`                    |
| Python           | `.py`                      |
| Rust             | `.rs`                      |
| Scala            | `.scala`                   |

Adding a language is one extractor plus tests — [the
how-to](code2doc/howtos/add-a-language.md) walks through it.

## The problem

When an AI code agent documents a codebase, the docs it writes start
rotting the moment the code moves. Nothing detects that "this claim is
now wrong" — so readers stop trusting agent-written docs entirely, and
every session re-derives context from scratch. Existing doc generators
either produce unanchored prose (verifiable by no one) or are
heavyweight wikis built for humans, not for the agent maintaining them.

## The idea

The agent (the **Operator**) writes and maintains the doc tree; the
tool checks it. Two design rules do most of the work:

- Every factual claim carries an **anchor** — a plain markdown link
  whose title carries a **fingerprint** (two hashes: signature + body)
  of the symbol it points at. Humans click the link; the tool verifies
  that the indexed span still matches the fingerprint. The anchor proves
  traceability, not that the surrounding prose interprets the code
  correctly — the agent or reviewer remains responsible for that. An
  anchor looks like this in a page:

  ```markdown
  [runStatus](../src/commands/status.ts "c2d:src/commands/status.ts#runStatus:0741c9365da1f37f.165c5277f56aa760")
  checks every declared page against the code as it stands.
  ```

  This one is live — it appears in this repo's own
  [dogfooded overview](code2doc/overview.md).

- A **manifest** declares the pages that should exist — few and typed
  (`overview` / `module` / `flow` / `howto` / `reference` / `api` /
  `schema` / `diagram`), never an auto-generated mirror of the code
  tree. Only `module` pages enforce coverage.
- The tool never calls an LLM. Zero cost, no API key, agent-agnostic.

## The four signals

`code2doc status` checks every declared page against the code as it
stands and reports:

| Signal   | Meaning                                                        | Action            |
| -------- | -------------------------------------------------------------- | ----------------- |
| Broken   | Symbol gone, signature changed, invalid anchor title, or local source link mismatch | Repair the anchor or review the claim |
| Drift    | Symbol exists, signature same, body changed                    | Review; `code2doc refresh` if the claim still holds |
| Ripple   | The anchor is fresh but a symbol it calls went stale since the selected baseline | Follow `via` to the change; most ripples need nothing |
| Missing  | A module's public symbol with no anchor on its module page     | Document it       |
| Unchecked (opt-in) | No anchor and no doc link on the page — nothing was checked | Advisory by default; `--fail-on unchecked` tiers it for CI |

When the code has moved, `status` prints the per-page table plus a
drill-down with reasons and hints (illustrative — this repo's own tree
is green right now):

```
STATE   TYPE       PAGE
fresh   overview   code2doc/overview.md
drift   module     code2doc/modules/core.md
broken  module     code2doc/modules/extractor.md
fresh   flow       code2doc/flows/status-check.md
fresh   howto      code2doc/howtos/add-a-language.md

code2doc/modules/core.md (module)
  drift   src/cache.ts#scan — body changed

code2doc/modules/extractor.md (module)
  broken  src/extractor/ts.ts#extractorForFile — symbol gone
    → maybe src/extractor/fingerprint.ts#fingerprintOf

6 pages: 1 broken, 1 drift, 0 ripple, 4 fresh.
```

Doc-to-doc links are checked too: a page renamed without its inbound
links is Broken, like any stale claim.

For a source anchor, use a relative URL from the documentation page to
the file named in the title. A line fragment such as `#L10` is optional.
External HTTP(S) URLs retain fingerprint checks without network requests.

Exit codes: `0` means the applicable checks passed, `1` Drift or Ripple,
`2` any Broken or Missing — so CI (or the agent itself) can gate on
severity; this is not a semantic fact-check of prose. `3` is
reserved for tool failure, keeping report semantics unpolluted.
The summary counts findings — every stale anchor, broken doc link and
missing symbol — so a Drift hidden under a page that also misses
symbols still shows in the counts (ADR-0009); the table stays one row
per page.
`--fail-on <classes>` contracts the gate to the listed classes
(`broken,drift,ripple,missing`, or `all` — the default): `status
--fail-on broken` lets a young tree accumulate drift while CI still
blocks on Broken claims. `unchecked` joins only when listed, so
`status --fail-on all,unchecked` is the strict CI form that also fails
on pages where nothing ran (ADR-0009). The report's `checks` counts
how many anchors, doc links and pages were verified.

Ripple compares against a cache snapshot written by `init`, `refresh`
or `status --update-baseline`; `status` itself never advances it
(ADR-0009 §5), so a retry reproduces its verdict until you review and
act. Every report exposes `rippleBaseline` (where the snapshot came
from); use `status --baseline <cache.json>` to pin one snapshot for
repeatable CI runs and `--require-baseline` to fail when none exists. A
clean checkout needs an explicit baseline before Ripple can be
evaluated.

### Fingerprint upgrades

A release that changes the fingerprint algorithm can report Drift on
anchors whose source did not change. Treat the first `status` after an
upgrade as a review pass: inspect every Drift claim against the current
source and run `code2doc refresh` only when the claim still holds.
Rewrite Broken claims as usual. The cache version also changes, so old
Ripple baselines are rejected. Recreate the baseline after the review
with `code2doc status --update-baseline`, and regenerate any explicit
`--baseline` cache used by CI.

## With an AI agent

code2doc is model-free by design: **judgment** (what to document,
where to anchor) is the agent's; **verification** (does the claim
still match the code) is a hash comparison no model can talk its way
past. Wiring it up:

1. Install the Operator skill into your agent — one line:

   ```
   npx skills add chutian0610/code2doc
   ```

   [skills.sh](https://skills.sh) detects your coding agent (Claude
   Code, Cursor, Codex, …) and installs the skill where that agent
   reads it. No installer handy? [SKILL.md](skills/code2doc-operator/SKILL.md)
   works copied into a skills folder or referenced from
   AGENTS.md/CLAUDE.md — it teaches the whole Operator workflow.

2. First tree, one sentence to the agent: *"Follow SKILL.md: document
   this repo, smallest module first."* It plans the manifest, writes
   anchored pages and iterates `status` to green.

3. From then on the agent runs `status` before finishing any code
   change and answers the signals per the table above.

4. Questions become durable. Once the agent answers a real question
   about the code, it distills the answer into a `howto` page — the
   question as the title, the answer as anchored prose. Usually this
   happens unprompted (a good answer will be asked again); a nudge
   works too — *"save that as a howto."* Ask *"why does my `@Singleton`
   binding create a new instance per `Provider` injection?"* once, and
   the next session loads the answer as a verified page instead of
   re-deriving the codebase.

The machine interface is `status --json` plus the exit codes; the
`→ maybe` rename hints and `via`/`depth` drill-downs let the agent act
on a signal without re-reading the whole repo.

See it end to end: [a Guice walkthrough](examples/guice-story.md) for
the human side of the loop, [an operator
transcript](skills/code2doc-operator/transcript.md) for the exact
actions the agent takes.

## In this repo

code2doc documents itself — see [code2doc/overview.md](code2doc/overview.md);
the dogfood tree is guarded by the test suite. Architecture decisions
live in [docs/adr/](docs/adr/).

Found a bug, or want a language supported? Open an
[issue](https://github.com/chutian0610/code2doc/issues).

MIT license.
