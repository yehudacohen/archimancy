# Native query GET transport

Status: transport, authoring/compiler binding and generated host routing implemented;
maintained identity and packaged application qualification remain in progress.

`createApplicationQueryGatewayHttpHandler` accepts explicit `getRoutes` entries,
each with an absolute path and registered query ID. GET does not enable the POST
snapshot/subscription/multiplex paths or expose a mutation operation. Existing POST
behavior remains available on its original paths.

Each GET request carries exactly one `input` URL parameter containing JSON. Use
`URLSearchParams` to encode it, for example `{ input: JSON.stringify({ limit: 1 }) }`.
JSON preserves the original query's numbers, booleans, arrays and objects without
implicit string coercion or a second input schema. Missing, repeated or extra
parameters fail before query execution. The encoded query string is bounded by
`maxRequestBytes`; invalid JSON or query-schema input returns a client error.

The transport passes the original Request and decoded input to `gateway.snapshot`.
That boundary retains the query's identity admission, authorization, trusted context,
transaction/snapshot, result budgets and signed cursor behavior. Responses use
`Cache-Control: no-store`. Query input belongs in a URL only when appropriate for URL
history and access logs; use the existing POST snapshot transport for sensitive input.

The loopback HTTP regression in `query-gateway.vertical.test.ts` exercises allowed
and denied principals, typed input failure, repeated/extra parameters, size limits
and method restrictions. It uses a controlled identity and snapshot fixture; it does
not qualify production sessions or PostgreSQL row isolation. The full query gateway
suite continues to cover POST snapshots, subscriptions and multiplexing.

Declare a read alias for a native model query:

```typescript
const http = application.http('entries');
export const ReadEntry = http.get('read', '/entries', EntryById);
```

`EntryById` must already be a native selection query. The method returns that same
query operation; its ordinary query-client behavior is preserved. There is no second
HTTP operation, handler callback or authorization policy. A GET response retains the
query snapshot envelope, including `value` and its cursor metadata.

The graph stores `{ server, name, path }` in the query node's `httpReads` field.
The operation catalog records each alias as another HTTP transport of that query.
The generated query gateway emits these exact path-to-query bindings. GET aliases
use the gateway's workload and the query's budgets, while the logical server name
is retained for the host's routing map. Paths must be literal; request input is the
single JSON parameter rather than path substitution. Mutation and Kubernetes query
bindings are rejected. A gateway rejects conflicting GET paths.

Export the returned query operation from the application entrypoint or include it
in an explicitly declared public gateway, following the existing publication rules.
The generated host routes GET aliases to that query gateway alongside its POST routes.
The generated host, maintained identity setup and exact-package runtime/recovery
campaign remain required; this transport alone does not complete first success.

The compiler tests include an exported GET alias through the full entrypoint pipeline,
with a committed SQL migration. This proves discovery, replay and generated gateway
binding; it does not claim that the emitted deployment has run against PostgreSQL.

Native GET host routing forwards the original request/path/input to its existing
query gateway using the declared runtime endpoint. TanStack Start uses Nitro
middleware restricted to the generated exact read-path set; unrelated application
paths continue normally. Reserved identity/health paths cannot be read aliases.
Actual packaged service/browser and identity qualification remain open.
