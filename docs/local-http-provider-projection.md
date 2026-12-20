# Local typed HTTP provider projection

The local supervisor derives a typed HTTP worker's provider requirements from
declared route dependencies. Native operation bindings reach their command
handlers and model databases; native transaction model bindings supply read/edit
database access. Object-store, workflow, job and index references are also explicit
dependencies. Callable provider bindings and selected workflow/job runtimes supply
their declared provider references directly.

This traversal follows known contract fields, not arbitrary nested `nodeId`
metadata. A reference in diagnostic metadata cannot grant a worker credentials.
Database environment projection is limited to models whose database provider is
in that worker's dependency closure; an unrelated model's environment name cannot
be aliased to the worker's first available database.

Previously the shared dependency traversal omitted servers. A generated HTTP
worker could therefore have a valid native model command binding and still start
without the database URL required by its emitted runtime. Merely setting a host
database variable did not repair the separate worker's environment.

Local-plan regressions cover operation and transaction paths without graph edges,
declared callable providers, unrelated database aliases and unrelated provider
credentials. Exact-package startup and the original authorized HTTP/RLS/restart
journey remain separate acceptance requirements.

Authorization receipts also need a database when a route has no model capability.
The compiler now shares that selection between HTTP emission and graph lowering:
declared operation/transaction stores take precedence; otherwise a single
unambiguous application model store supplies admission storage. Workflow-only and
capability-free HTTP routes therefore retain an explicit dependency on that store.
The host similarly records its selected canonical identity/admission database for
both legacy and provider-evidence identity paths. These edges survive selected
profile compilation and feed target planning; they are not an installed override.

Multiple possible fallback stores are never resolved by choosing the first one.
Conflicting provider/Secret identities behind one environment name are rejected.
An unrelated database remains outside a workload's credential projection. The
new compiler/local-plan tests cover both route shapes, host admission, ambiguity,
unrelated-store exclusion and idempotent graph lowering; a real emission test
checks the retained graph dependency. Existing callers must rebuild generated
graphs and packages to consume this correction. No public runtime ABI changed.

Local application hosts allow up to 180 seconds for the first successful health
response. Development hosts can spend up to 120 seconds in isolated discovery and
then transform server modules on the first request; a fixed 30-second allowance
could stop an otherwise progressing cold start. Readiness still requires a
successful HTTP health response and the supervisor retains its finite deadline
and owned-resource cleanup. Fast hosts proceed immediately. This startup allowance
does not qualify sustained memory use or customer-facing performance, and it does
not change production target probes.
