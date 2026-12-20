# Authored HTTP paths at the application host

Exported typed HTTP handlers retain both their canonical runtime operation URL
and their authored method/path at the application host. GET aliases for native
queries and typed writes may share a path: the host selects the declared method
before forwarding to its existing worker. Colon path parameters retain the worker's
matching semantics, and forwarding preserves the original path, encoding, query,
body, credentials and response. Authorization remains in the declared worker.

The generated `hasApplicationHttpRoute` predicate lets the Start middleware claim
authored query, HTTP and webhook paths while leaving unrelated application routes
alone. The existing `httpReadPaths` export remains available. Framework-reserved
paths cannot be captured by authored routes, including parameter patterns.
Conflicting native-query GET ownership and overlapping same-method patterns across
different HTTP workers fail compilation instead of depending on route order.
The current webhook routing table records path ownership without a method. Until
that contract carries methods, webhook paths are exclusive: overlapping typed
routes (including parameter patterns and distinct methods) and query GET aliases
fail compilation. This conservative rule preserves provider authentication.

Unexported typed handlers remain private. Unsupported methods on a native query
alias retain that gateway's 405 response; unrelated paths fall through to existing
404/application routing, and worker authorization denials pass through unchanged.

Previously a GET alias claimed its pathname regardless of method, while exported
typed handlers were forwarded only through their canonical runtime URLs. A valid
POST sharing a query path therefore reached the query worker and returned 405.
Generated-routing execution tests cover the shared path and request/response
preservation; real provider, database and restart acceptance remain required in
the exact-package starter campaign.
