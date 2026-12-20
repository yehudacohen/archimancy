# Query subscription lifecycle

Application query subscriptions use one physical HTTP/SSE stream for the
currently active logical query stores. Removing a logical subscription, an
intentional store disconnect, or a failed logical membership reconciles that
physical stream before a replacement is opened. The gateway checks the request
abort signal after each awaited admission step, so a cancelled stale pump cannot
acquire a subscription lease after cancellation. Every successful limiter
acquisition is paired with one release when the physical stream ends.

Multiplex error frames may include a positive `retryAfterSeconds` value. The
HTTP query transport preserves that value as structured metadata on the `Error`
sent to the subscription callback. `ApplicationQueryClient` uses the server
hint for its next reconnect, bounded by the configured `reconnect.maxMs`; when
the frame has no hint, the configured exponential reconnect policy remains in
effect. Intentional aborts retain the controller identity guard and do not
schedule a reconnect.

The default per-principal subscription budget remains 20 and is enforced by the
shared query and public-stream limiter. A request that would exceed either the
per-principal or total budget fails closed with a typed subscription-limit
response.

These guarantees are covered by the in-process gateway/HTTP regression in
`packages/archimancy/test/query-gateway.vertical.test.ts` and client transport and
store regressions in `packages/client/test/`.
