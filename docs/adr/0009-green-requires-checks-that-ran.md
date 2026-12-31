# A green report requires checks that ran

Seven fixes landed against v0.6.0 in two days, and they were one bug seven times. `status` exited 0 with the manifest gone because an empty page list is vacuously fresh (#47). `--fail-on drift` exited 0 because the gate read the page's worst state, under which a Drift anchor had been absorbed by a Missing symbol (#46). A body edit inside a string literal stayed fresh because the normalizer folded whitespace there too (#48), and a Python re-indentation stayed fresh because the normalizer ignored indentation altogether. An anchor whose title did not parse, or whose local URL pointed elsewhere, could pass as fresh. A Ripple-only failure went green on a bare retry because the check advanced the very baseline it compared against (#49). And the summary said "all accurate" over pages and projects on which nothing had been checked (#50).

Each fix was correct, and each was shaped like its repro: one more branch, one more pinned case. The tool's one promise is that agent-written docs cannot lie silently; every one of those bugs broke it the same way — a green exit that no check had produced — and the next one will arrive in a shape none of the pinned cases cover. This ADR names the invariants the seven violated, so that a fix answers "which invariant, and what would have found the class" instead of "which repro".

## Decision

Five invariants govern the report and the exit code. A change that breaks one is a bug whatever its shape, and its fix ships a test at the class level — a property over inputs or a generator of inputs — not only the repro that reported it.

1. **Missing input fails closed.** A config, manifest or baseline that the command needs but cannot read is a tool failure (`exit 3`), never an empty success. "Needs" is explicit: Ripple needs a baseline only when Ripple is in the gate and the operator asked for one (`--require-baseline`, invariant 5). An anchor title or local URL that does not parse is a Broken finding, never fresh.
2. **Exit is a pure function of findings × gate.** The report holds a flat list of findings — every stale anchor, broken link, missing symbol and unchecked page. Page state, summary counts and exit tier all derive from that list, and nothing aggregates before the gate. A selected class tiers the run whenever one finding of that class exists, whatever else sits on the same page.
3. **Normalization drops only what the language's AST treats as trivia.** A fingerprint is computed over the symbol's span with comments cut and whitespace collapsed outside literals, and the equivalence is pinned per language: two edits of the same symbol yield the same fingerprint exactly when the span's AST modulo trivia is unchanged. The oracle is the language's own parser. A literal form the normalizer has not met — raw strings, text blocks, triple quotes, significant indentation — is covered by adding a mutation rule, not by waiting for a report.
4. **The report says what was checked.** Every report carries the counts of checks that ran (anchors, doc links, pages, baseline). A page with no anchor and no doc link is **Unchecked**, a finding class distinct from fresh. The default gate leaves it advisory — ADR-0008's ergonomics stand — and `--fail-on unchecked` tiers it for CI. No summary line claims accuracy over zero checks.
5. **A check does not advance its own baseline.** `status` reads the cache and never writes it. The snapshot Ripple compares against is written by `init`, by `refresh`, and by `status --update-baseline` for the reviewed-nothing-to-do case. A retry reproduces the first verdict until the operator acts, and `--baseline <cache.json>` keeps pinning a snapshot for CI.

Three alternatives were rejected:

- **More pinned repros.** Each of the seven fixes already pinned its repro; the class survived because the next shape differs. Pinned cases stay as regression guards and stop being the only guard.
- **Fail closed everywhere by default.** A first `status` after `init`, a howto with no anchors and a project with no pages are legitimate young-tree states; making them red by default would teach operators to ignore the gate. Strictness is opt-in per class (`unchecked`) and per flag (`--require-baseline`), and the default gate keeps its historical exit tiers.
- **Keeping `status` as the baseline writer.** It makes the local loop one command shorter and makes every retry untrustworthy (#49). The one-command loop survives as `--update-baseline`.

## Consequences

- Amends ADR-0008: the "nothing was checked" note stays advisory under the default gate and becomes the Unchecked finding class that an opt-in gate can tier.
- `--fail-on` gains `unchecked`; `all` keeps meaning the four historical classes, so existing CI contracts do not change. `--require-baseline` turns "Ripple not evaluated" into a tool failure when Ripple is in the gate.
- `summary` counts findings per class; page-level worst state stays on the page report. A consumer reading `summary.drift` no longer misses a Drift anchor hidden under a Broken page.
- The glossary gains **Finding**, **Gate** and **Unchecked**.
- `status` stops writing `.code2doc/cache.json`. The Operator skill, the README's Ripple section and the dogfood pages change accordingly, and tests that relied on a retry going green are rewritten to pin the new semantics.
- A fix for a violation names the invariant in its commit and adds the class-level test; the PR checklist asks for both.
- Out of scope: whether the prose interprets the code correctly (ADR-0001, spec #1) and the call-edge heuristics (ADR-0004).
