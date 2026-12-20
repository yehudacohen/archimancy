# HTTP operation authorization failures

A typed HTTP handler invoking a model operation still needs that operation's
explicit role or service grant. Admission to the HTTP route does not grant its
callee. Keep trusted owner scope and model RLS in force alongside the operation
grant; do not replace the grant with unconditional route authorization.

Generated HTTP workers return `403` with `authorization_denied` for typed
operation authorization denials, including missing/revoked grants and durable
authorization revalidation failures. The response omits private principal and
operation diagnostic details. Authentication rejection remains `401`.

Only typed authorization failures use this mapping. Missing or invalid generated
execution bindings, command processing failures and arbitrary exceptions remain
server errors. Matching an exception message is insufficient to classify denial.

The mapping does not retry a request or change its retained outcome. A rejected
operation must remain effect-free; after an intended policy correction, qualification
must inspect the original request's admission/effect state and preserve its identity.
Generated-handler regression evidence is separate from exact packaged runtime
qualification and maintained-line integration.

## Route-admission observation

A typed HTTP route first authorizes its own canonical `http.route` operation,
including a route that has no direct operation bindings and calls a workflow.
`oauthClient(...).can(route)` declares a permission/grant selection; the admitted
principal still must match the current catalog, exact workload identity, scope,
audience and transport. The normalized application `authorize` decision also
participates. Calling a route never self-grants an operation.

When this first decision refuses, generated servers emit
`archimancy-http-authorization-denied` with phase `http-route-admission`, an
allowlisted authorization code, bounded sanitized static server/route/operation
identities and `applicationPolicyAllowed`. Read this owning diagnostic to
distinguish no grant, policy denial, empty scope, catalog/context mismatch,
audience/transport denial and revoked/expired/exhausted grants. Unknown codes are
reported as `AUTHORIZATION_DENIAL_UNCLASSIFIED`. The public response remains
`403 authorization_denied`; private decision messages and principal/input/grant
material are withheld. Logging failure preserves the denial.

After route admission, the successful receipt enters signed workflow admission.
The gateway's workload caller authentication is separate; a grant-classified
workflow start still needs its explicit workflow authority, while the existing
application-policy start follows its internal admission contract. A gateway
401/403 uses `workflow_authorization_denied`. Durable operation authorization can
also become the outer `authorization_denied`, so response text alone does not
prove which boundary failed. The new diagnostic covers route admission only.
Rebuild a captured web artifact to include it; no operator SQL or authority
broadening is required to obtain this code on the next original request.
