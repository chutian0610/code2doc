# Page types carry no coverage beyond module

The doc tree grew three types whose subject has no symbol to count: an API page describes routes, a schema page describes tables, a diagram page describes an arrangement. Coverage — the Missing signal of ADR-0003 — is defined over the public symbols of one source directory, so a type whose facts are not symbols cannot carry it without inventing something to count.

## Decision

A page type decides one thing: whether anchor coverage is enforced. Only `module` enforces it, and that stays true as `api`, `schema` and `diagram` join the list. Pages of every other type are checked exactly as `howto` pages always were — every anchor written on them is verified, and nothing is required to be written.

Coverage for the new types would need an anchor target that does not exist. A route lives in a decorator or annotation string, a table lives in DDL, a diagram is a picture, and ADR-0003 resolves anchors by file plus symbol name. A claim about any of them can only be anchored to the handler, to the entity class, or to nothing. Those anchors still carry weight — a route string sits inside the handler's signature span, so changing it is Broken — but they cannot become a completeness rule without a second anchor grammar.

Three alternatives were rejected:

- **File-level anchors** (`c2d-file:<path>:<hash>`) would make DDL, OpenAPI documents and diagram sources anchorable, and would reopen ADR-0003 to buy enforcement this decision does not want.
- **A directory convention with no new types** (`apis/`, `schemas/`, `diagrams/`) keeps every page typed `howto`, which leaves the type invisible in `status` output and in the README an Operator reads before writing.
- **Per-type enforcement** (an `api` page must anchor every route it declares) makes the type decide something other than coverage, and there is still no symbol set to enforce against.

## Consequences

- A page carrying no anchor and no doc link reports fresh **with a note**, for every type: nothing on it could be checked, and a tool whose promise is that the docs cannot lie should say so instead of printing "accurate". The note is advice — it changes no state and no exit code.
- ADR-0003's "page-level fresh is the glossary's Accurate" holds for pages that carry claims the tool can check. The note marks the pages where it does not.
- Adding coverage to these types later is a breaking change for every page already written, because the rule to satisfy does not exist yet.
- `reference` stays the type for lookup tables that belong to no subject. A table of routes is an `api` page.
