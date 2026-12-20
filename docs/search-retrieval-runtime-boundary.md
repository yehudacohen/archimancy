# Search and retrieval runtime contracts

Use `@archimancy/web-search/contracts` for provider-neutral search/retrieval types
and normalization in runtime code. The subpath has no application authoring
side effects or Node imports. Existing root exports retain the same implementations
and types; provider constructors remain at the root. Runtime binding metadata
continues to use the separate runtime-contract entrypoint.

The bounded HTTP retriever imports the pure subpath. Its DNS-pinned HTTP/HTTPS
transport, address filtering, redirect bounds, cancellation, content limits and
hashing are unchanged. A source bundle regression rejects dependencies on the
application authoring graph and verifies only its five required Node built-ins
remain external. Public root normalization function identity is also tested.

This separation reduces a runtime bundle; it does not qualify Celld APIs, replace
the SSRF-protected transport or place application callbacks inside Durable Objects.
Exact packed-artifact inventory, maintained integration and relevant downstream
journeys remain separate acceptance obligations.

The SearXNG `./runtime` adapter also imports the pure contracts. Its browser bundle
has no external Node dependencies and retains only runtime/normalization modules.
This does not change its endpoint, fetch, cancellation, timeout, response bounds
or provenance semantics. A bundle regression complements its behavior tests;
actual Celld execution remains separate.


### Relational journal model-wide invalidation

The relational search source's `retentionFloor` is the earliest position from
which **complete incremental replay** is possible. It includes retained-history
pruning and the latest selected-model `invalidate`/`reset` record with SQL NULL
or JSON null identity. These records intentionally have no scalar primary key: a sharedWhen
mutation can affect visibility or inverse dependencies beyond one root.

The source observes that barrier, the retained floor, frontier and bounded page
in one PostgreSQL statement snapshot. The barrier applies even when the page
ends before its record. It returns only row changes at or beyond the effective
floor; it never invents an identity. Both maintained search runtimes check the
floor before applying the page, mark `rebuildRequired`, and report the existing
`ARCHIMANCY_SEARCH_REBUILD_REQUIRED`. Here this means unavailable incremental
history, not necessarily physically pruned journal rows. The emitted worker
already handles that class by building an authoritative snapshot generation.
A snapshot at/after the barrier can catch up normally. Another invalidation
while rebuilding refuses the candidate before generation activation and requires
a newer snapshot. Rebuild page/catch-up bounds remain in force.

This favors correctness over update cost: a shared mutation can cause a complete
index rebuild. No RLS policies, grants, journal records or retained model data
are changed. A malformed identity on an ordinary row change still refuses.
The search worker's existing private `GET /ready` body contains `lastError` for
caught failures; raw error text should stay in private diagnostic evidence.
