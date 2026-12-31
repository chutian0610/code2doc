# Commands module (`src/commands/`)

The Operator entrypoints behind `src/cli.ts`. Each is one `run`
function plus the JSON types it prints — the stdout contracts are the
tool's public interface. Their shared preamble lives in `common.ts`:
[currentCache](../../src/commands/common.ts "c2d:src/commands/common.ts#currentCache:38e0eac69559bc5c.99fb3359b3b8fae4")
brings the cache to current state — a missing config is a tool failure,
never a signal — writes the snapshot unless the caller passes
[CurrentCacheOptions](../../src/commands/common.ts "c2d:src/commands/common.ts#CurrentCacheOptions:f3fee40672c9d28a.724210d0bee1d645")
with `persist: false` (ADR-0009 §5: a read-only check never advances its
own baseline), and hands the command its config plus
[CurrentCache](../../src/commands/common.ts "c2d:src/commands/common.ts#CurrentCache:1a3c768b3f1a2037.3a8f3d1e8789d9fa"):
the previous cache for baselines and the fresh one for every comparison.
[requireKnownFlags](../../src/commands/common.ts "c2d:src/commands/common.ts#requireKnownFlags:2b1e9560da637e34.b03718d017e71649")
rejects a typo'd flag or stray argument with exit 3: a silently ignored
flag would change what the command checks or writes without saying so.
[staleBuildNote](../../src/commands/common.ts "c2d:src/commands/common.ts#staleBuildNote:7bd4d8226fed3487.d1e83631a3bd6ab7")
compares the running build's dist against its own src — sources newer
than the build yield the advisory `→ dist is older than src — rebuild
(npm run build) before trusting this report`, carried as the report's
top-level `note`; the check cannot apply outside a dev checkout, since
the published package ships dist alone.
[requireFreshBuild](../../src/commands/common.ts "c2d:src/commands/common.ts#requireFreshBuild:9474c9ce2dd9a671.0a1b118987f5e468")
is the write paths' hard form of the same check: init and refresh sign
fingerprints into the doc tree, and `status --update-baseline` persists a
Ripple snapshot; data written by an older build is wrong, not weak
advice — refuse with exit 3.
Every public export of `src/commands/` is anchored here (the
**Missing** guarantee for this module).

## `init.ts` — set a repo up

[runInit](../../src/commands/init.ts "c2d:src/commands/init.ts#runInit:b9a5aa6abd9d8b1c.b2b84407cd65a0a6") is idempotent scaffolding:
it writes config, manifest and doc-tree README only when absent, scans
the repo, persists the cache, appends the cache dir to `.gitignore`,
then prints one JSON report and exits 0. The report is the Operator's
planning surface: per-directory module stats plus **every public symbol
with its fingerprint**, ready to be pasted into anchors. A build older
than its own sources refuses the whole write (exit 3) — the symbol
index it would hand the Operator would carry an older extractor's
fingerprints.

- [ModuleReport](../../src/commands/init.ts "c2d:src/commands/init.ts#ModuleReport:c4cc0e9af27b0da6.9429aefec3c9c733") — one source directory: file count, public symbol names, internal count
- [InitReport](../../src/commands/init.ts "c2d:src/commands/init.ts#InitReport:c21ef6755c6d27a5.96a395645a891bf9") — paths, files scanned, modules, public/internal totals, the symbol list

## `status.ts` — the verification pass

[runStatus](../../src/commands/status.ts "c2d:src/commands/status.ts#runStatus:0741c9365da1f37f.516aba84883bee22") brings the cache to
current state, validates the manifest and reports every declared page:
anchors verified (fresh ones additionally checked for **Ripple**), doc
links existence-checked, module pages audited for uncovered public
exports. Default output is a per-page freshness table plus drill-down
details; `--json` prints the same report machine-read. A build older
than its own sources adds the advisory `note` to both outputs instead
of trusting itself, and the exit tier ignores it — advice never gates.
A page with no anchor and no doc link carries the same kind of
advisory note: nothing on it could be checked; `--fail-on unchecked`
tiers it (ADR-0009 §4), and the report's `checks` says how much ran.
Exit codes: 0
clean, 1 Drift or Ripple, 2 any Broken or Missing — gated by
`--fail-on <classes>`: only the listed classes tier the run, so a tree
can accumulate Drift while CI still blocks on Broken (`all`, the
default, keeps the four historical classes; `unchecked` joins only
when listed). `--baseline <cache>` compares Ripple against an explicit
fixed snapshot; `--update-baseline` writes the current cache after
printing the report; and `--require-baseline` refuses to pass a Ripple
gate when no snapshot is available.

- [PageState](../../src/commands/status.ts "c2d:src/commands/status.ts#PageState:2941edf508871e40.13ec642a30e8e835") — a page's state is the worst of its anchors
- [AnchorReport](../../src/commands/status.ts "c2d:src/commands/status.ts#AnchorReport:8f95274a700692b1.8724c13daea2c914") — one anchor: symbol, state, reason, ripples, candidates, advisory note, line
- [LinkReport](../../src/commands/status.ts "c2d:src/commands/status.ts#LinkReport:4942d478f8423140.b70e7e2b52321692") — one doc link: target, resolved path, state, reason, line
- [PageReport](../../src/commands/status.ts "c2d:src/commands/status.ts#PageReport:1e2873ac1a19bd02.f499720468402d6f") — one page: anchors, links, missing symbols, optional note
- [StatusReport](../../src/commands/status.ts "c2d:src/commands/status.ts#StatusReport:0fe0b3377dbe2ba7.bc28b7116131129e") — pages plus the finding-count summary (unchecked included), the checks that ran, the Ripple baseline report and an optional build-advisory note
- [FindingClass](../../src/commands/status.ts "c2d:src/commands/status.ts#FindingClass:6d26e76b3d95bcb2.a88f8486265ad730") — the class of one check result: broken, drift, ripple, missing, unchecked
- [Finding](../../src/commands/status.ts "c2d:src/commands/status.ts#Finding:75f1b42042c54cb7.1831f2bd777cbc15") — one atomic check result: class, page, subject, reason, line
- [findingsOf](../../src/commands/status.ts "c2d:src/commands/status.ts#findingsOf:f2e55398a7a3121a.e11a774497723fc5") — the flat finding list (ADR-0009 §2), including a page-level finding for structural failures
- [findingSummary](../../src/commands/status.ts "c2d:src/commands/status.ts#findingSummary:402e6406de023cec.62fb045a3e81dbe1") — the summary as finding counts per class, the only aggregation before the gate
- [exitTier](../../src/commands/status.ts "c2d:src/commands/status.ts#exitTier:c7da781eabcfa36e.717fdb1ad2b82612") — exit tier as a pure function of the finding-count summary × gate
- [RippleBaselineReport](../../src/commands/status.ts "c2d:src/commands/status.ts#RippleBaselineReport:b5783e966c6e5fcd.f9be7e62b928643c") — whether Ripple had a baseline and whether it came from the last snapshot or an explicit cache

The walk through a single check is a [flow](../flows/status-check.md);
the machinery it calls lives in the [core module](core.md).

## `refresh.ts` — the reviewed re-sign

[runRefresh](../../src/commands/refresh.ts "c2d:src/commands/refresh.ts#runRefresh:6d00252be1ee403d.82628f3b0a2de76a") is the
maintenance half of the loop: it brings the cache to current state,
then re-signs every manifest-declared anchor whose symbol kept its
signature but whose body moved — the recorded verdict that a reviewed
Drift claim still holds. A build older than its own sources is refused
outright (exit 3): re-signing from an older extractor would write
fingerprints the current build will not recognize. It never masks
**Broken** (ADR-0007). Invalid titles, mismatched local paths, changed
signatures, vanished symbols and missing pages each produce an
[UnresolvedEntry](../../src/commands/refresh.ts "c2d:src/commands/refresh.ts#UnresolvedEntry:4019d67be92811b7.d62c8cf444879d20")
with a location and reason. These entries keep their original text and
fail the run with exit code 2. `--json`
prints the [RefreshReport](../../src/commands/refresh.ts "c2d:src/commands/refresh.ts#RefreshReport:cc6354922a3c53cb.7f2fb8f417d68199"):
`refreshed` and `unresolved` lists of
[RefreshEntry](../../src/commands/refresh.ts "c2d:src/commands/refresh.ts#RefreshEntry:32a64814d56ae313.51a2d1635e58fdb8")
locations.

Back to the [overview](../overview.md).
