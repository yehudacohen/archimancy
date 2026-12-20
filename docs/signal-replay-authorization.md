# Signal terminal responses and current authority

An idempotency key identifies an already committed action. It does not authorize
reading its retained input, actor or receipt. Both memory and PostgreSQL stores
consult the supplied resolution authorizer before returning an idempotent or
other terminal response, using their locked current signal state. Denial does
not change the decision, append outbox facts or repeat terminal finalization.

The HTTP signal gateway uses its existing `authorizeRead` callback for terminal
responses and `authorizeAction` only for a fresh action. An authorized same-key
replay returns the original committed result/receipt, not the new read receipt.
One-time action grants remain retired. A caller whose only grant was retired can
receive403 until it has independent current read authority; replay never restores
that grant or substitutes a role, principal or retained receipt for authorization.

For PostgreSQL replay, `authorizeRead` receives the existing transaction just as
action authorization does. Generated gateways pass it to the maintained operation
authority, so the current policy lookup stays in the same owning transaction.
Read callbacks must be policy lookups, without network/business effects under the
store lock. Direct runtime resolution authorizers see `request.signal.terminal`
and must choose the appropriate current read policy for retained responses.

Trusted low-level store callers may still supply their own authorization receipt
instead of a callback and remain responsible for its current authority. The store
does not authenticate receipt DTOs. HTTP callers cannot supply those receipts;
the server derives them from genuine authenticated identity and current policy.

Source regressions use neutral memory and SQL ports. Physical PostgreSQL,
generated application adoption and customer behavior require their own actual
qualification; source changes do not claim those results.

Signal action request bodies use the shared streaming gateway JSON reader.
`maxRequestBytes` must be a positive safe integer and limits bytes during reads,
including chunked bodies without a length header. The first crossing chunk
refuses with the existing `payload_too_large`/413 response without reading the
tail or waiting for source cancellation. Invalid UTF-8, duplicate decoded JSON
keys and malformed JSON refuse with `invalid_json`/400 before action authority
or finalization; syntactically valid malformed envelopes retain
`invalid_request`/400. Transport deadlines remain transport-owned, and abort
interrupts a pending read. This does not bound memory already allocated by a
transport or one supplied chunk, nor establish a general request timeout.
