# code2doc

code2doc turns a codebase into living documentation. An AI code agent operates the tool; the docs it maintains are read by humans and other agents.

## Language

**Operator**:
The AI code agent that drives code2doc. The only kind of user the tool is designed for.
_Avoid_: user (overloaded — see Reader)

**Reader**:
Anyone who consumes the generated docs: a human onboarding to the codebase, or another agent loading context.

**Accurate**:
A doc is accurate when every factual claim in it is traceable to a code anchor, and any code change that invalidates an anchor marks the doc stale.
_Avoid_: correct, up-to-date (unverifiable senses of "accurate")

**Stale**:
A doc whose anchors no longer match the current code. Staleness is detected and reported, never silently ignored. Two levels: Broken and Drift.

**Broken**:
A stale anchor whose symbol no longer exists or whose signature changed, or an anchor with a malformed title or mismatched local source path. A code change calls for claim review. An invalid link or title calls for anchor repair.
_Avoid_: invalid, dead

**Drift**:
A stale anchor whose symbol still exists with the same signature but a changed body. The claim may be outdated; review recommended.
_Avoid_: outdated (imprecise)

**Fingerprint**:
The identity of a symbol as an anchor target: a pair of hashes — one over the signature, one over the body. Signature change or disappearance → Broken; body-only change → Drift.

**Anchor**:
A machine-verifiable reference from a factual claim in a doc to a code location. A Markdown link carries the symbol fingerprint in its title, and a local URL resolves from the page to the named source file.
_Avoid_: link, reference (too generic)

**Page**:
A unit of the doc tree, typed (overview / module / flow / howto / reference / api / schema / diagram). Pages are few and precise, declared in the manifest — never an auto-generated mirror of the code tree. The type decides whether anchor coverage is enforced: only module pages enforce it. A page reports fresh when every anchor and doc link on it holds; a page carrying neither is reported fresh with a note, because nothing on it could be checked.

**Flow**:
A page explaining one core execution path or piece of critical logic — dynamic behavior, as opposed to the static structure of an overview. Anchored along the symbols it walks through; no coverage requirement (which paths deserve a flow is judgment, declared in the manifest).

**Missing**:
A public symbol with zero anchors in its module's page — the doc-gap signal, reported alongside Broken and Drift. Enforced for module pages only.

**Manifest**:
The declared list of pages that should exist. Planned by the operator at init, evolved as the code changes.

**Doc link**:
An ordinary Markdown link from one page to another page of the doc tree. A missing target is reported as Broken.
_Avoid_: dead link

**How-to**:
A page born from a user question, distilled by the operator into anchored markdown. A first-class page: it goes stale like any other.
_Avoid_: FAQ, answer, tutorial

**API page**:
A page whose subject is the protocol a codebase exposes — its routes, their inputs and outputs, written from the caller's side. Anchors point at the handlers that serve it; a route string lives in the handler's signature, so changing it is Broken.
_Avoid_: endpoint doc, API reference

**Schema page**:
A page whose subject is the data a codebase persists — its entities, their fields and the relations between them. Anchors point at the entity classes; constraints that exist only in DDL are anchored by nothing.
_Avoid_: data model, DB schema

**Diagram page**:
A page whose subject is the static arrangement of a system's parts, carried by a diagram (mermaid) with the prose it needs. It links to the pages it draws instead of anchoring symbols.
_Avoid_: architecture diagram, map

**Finding**:
The atomic result of one check: a stale anchor (Broken or Drift), a broken doc link, a Missing symbol, a Ripple on a fresh anchor, or an Unchecked page. Page state, summary counts and the exit tier all derive from the flat finding list (ADR-0009).
_Avoid_: issue, state (a signal names the class, a finding names the instance)

**Gate**:
The selection of finding classes that decide the exit code, chosen with `--fail-on` and defaulting to the four historical classes (broken, drift, ripple, missing). `unchecked` is opt-in (ADR-0009).
_Avoid_: filter, threshold

**Unchecked**:
A page on which no check ran — no anchor and no doc link on it. Distinct from fresh: nothing was verified, so nothing is claimed. Advisory under the default gate (ADR-0008); `--fail-on unchecked` tiers it (ADR-0009).
_Avoid_: empty page, accurate by vacuity

**Ripple**:
An indirect staleness signal: the anchored symbol's own fingerprint is unchanged, but a symbol it (transitively) calls went stale (Broken or Drift). Missing never propagates — it is a coverage signal, not a code change. Evidence weaker than Drift: review recommended, rewrite not implied.
_Avoid_: indirect drift (dilutes Drift), cascade, secondhand

**Call edge**:
A caller→callee relation between symbols, built by name heuristics (import resolution, same-file uniqueness, global-name uniqueness) — not a resolved reference. Deliberately incomplete by design.
_Avoid_: reference, dependency (too generic)

**Refresh**:
The operator's maintenance action for reviewed staleness: re-signs an anchor's fingerprint after a Drift verdict was judged claim-still-holds. Refresh resolves Drift and never masks Broken — a signature-changed or vanished symbol can only be fixed by rewriting the claim.
_Avoid_: sync, touch up, auto-fix

**Blind spot**:
A case the call-edge heuristics intentionally do not cover, where a real dependency yields no edge. Documented, not hidden: a missing edge is tolerated, a false edge never is.
_Avoid_: limitation, bug
