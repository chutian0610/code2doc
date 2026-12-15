# How code2doc is put together

*Distilled from an Operator's need to see the whole shape in one place:
the two commands, the machinery behind `status`, and the extractor
registry that hides language differences.*

```mermaid
graph TD
  cli["cli.ts — dispatch"] --> init["commands/init.ts"]
  cli --> status["commands/status.ts"]
  status --> cache["cache.ts — scan"]
  status --> anchors["anchors.ts — checkAnchor"]
  status --> links["links.ts — checkDocLink"]
  status --> manifest["manifest.ts — validateManifest"]
  status --> ripple["ripple.ts — resolveEdges"]
  cache --> registry["extractor/registry.ts"]
  registry --> ts["extractor/ts.ts"]
  registry --> java["extractor/java.ts"]
  registry --> python["extractor/python.ts"]
  registry --> rust["extractor/rust.ts"]
  registry --> scala["extractor/scala.ts"]
```

The diagram shows the arrangement, not the guarantees. Two commands
dispatch from the CLI: `init` sets a repository up, and `status` is the
product — it re-indexes the code and checks every declared page.

What each check means — Broken, Drift, Ripple, Missing — is spelled out
in [the status check, step by step](../flows/status-check.md). The
machinery behind it is anchored in the [core module page](../modules/core.md)
and the [commands page](../modules/commands.md); the language
differences hide behind the interface the
[extractor module page](../modules/extractor.md) describes. This page
carries no anchors of its own: it is a view over those pages, and the
claims they anchor are the ones the tool can check.
