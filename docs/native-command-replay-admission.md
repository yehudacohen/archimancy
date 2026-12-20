# Native command replay admission

Typed HTTP command calls reserve their durable authorization admission in the
command database before publication or polling for a retained result. The task
operation runtime and PostgreSQL command processor share the existing transactional
admission implementation and evidence comparison. This closes the race where a
changed request could receive a previously committed result before the processor
validated the new message.

The scope remains binding, model, target, idempotency key and trusted context.
A receipt with different durable evidence conflicts. Receipt evaluation IDs, receipt
admission timestamps and principal admission timestamps identify the fresh
authorization evaluation, so the task runtime, processor and public command gateway
exclude them from retry comparison. Every other receipt field remains evidence: an
authority revision, permission, grant, target, scope, reservation or expiry change
still conflicts. Current authorization still runs on every invocation. No provider
metadata can authorize this operation or bypass native command validation.

An operation call has one command id per invocation, alias and idempotency key,
and the event log deduplicates that id. A replay can still compute another scope
when its handler regenerates the input, such as a fresh random target id. The task
runtime then adopts the command first admitted under that command id, in the same
transaction lock as admission: it publishes nothing and waits for the original
result. The admitted principal and trusted context must match; otherwise the
replay conflicts. A generated HTTP route also records a digest of its request (method, route,
path parameters, query and canonical body) with each admission, indexed by
binding and idempotency key. A command the same caller admitted under that key
for a different request refuses the new one with `409`, naming the key:
`{"error":"idempotency_conflict","idempotencyKey":"...","message":"..."}`.
The same request replays its first result even when its handler regenerates
the target. Webhook routes key on the provider's event id and record no
request digest.

An admitted command is delivered even when its caller stops right after
admission. The admission transaction also writes the command's envelope to
`archimancy_command_outbox`, so committing the admission commits its delivery.
The call then publishes that envelope itself and marks the row published. The
row is dated 5 seconds ahead, and the command processor's outbox relay only
takes rows whose date has passed, so the relay, woken by the same commit, does
not publish a command its call is publishing. When the call stopped, or its
publication failed transiently (the event log was not ready, the connection
was reset), the relay publishes the row once its date passes, and a retry
waiting on that command gets its result a few seconds later instead of timing
out after 120 seconds. A call whose own publication failed transiently keeps
waiting for the relayed result; only if none arrives does it time out, with the
publication error as the timeout's cause. An identical retry publishes the
stored envelope while its row is pending and nothing once it is published. A
command admitted before this change has no outbox row: a retry that
regenerates its target still waits on it, and an identical retry republishes
it.

A permanent refusal ends the wait at once. The event log reports one by
rejecting with `ApplicationEventLogRefusalError` (from
`@archimancy/archimancy/event-log-refusal`, a leaf entrypoint providers can import
without loading the adapter registry), whose `code` is an
`archimancy-eventlog-*` diagnostic: `binding-invalid` (a missing or malformed
event-log binding), `stream-incompatible`, `stream-mismatch` or
`stream-missing` (the stream is not the one the application needs),
`authorization-refused` or `permission-refused` (the workload's credentials or
its permission for the subject), and `message-refused` (the message breaks the
log's limits). Each provider derives it from its own error taxonomy: NATS from
its error classes, Kinesis from its modeled exceptions, and Rivet from a
structured error with a client-error (4xx) status that is not engine
unavailability, a timeout or a rate limit. Any other failure counts
as transient. Whoever meets the refusal, the call or the relay, records it on
the command's outbox row (`refusal`, with `published_at` set, so the relay does
not take the row again), and the waiting call fails with
`ApplicationTaskOperationFailedError` (`failure: 'event_log_refused'`), whose
message names the event log's code and cause. A generated HTTP worker returns
`500` with `event_log_refused`. Nothing was executed; a retry with the same
idempotency key reopens the row and publishes it again, so it succeeds once the
event log or the request is fixed. The relay moves on to the rows behind a
refused one.

Generated typed HTTP workers return `409` with `idempotency_conflict` for the
specific admission conflict error. A durable command processing failure returns
`500` with `processing_failed`. The response carries only the failure code.
A deterministic database refusal (unique, foreign-key, check, not-null or
exclusion violation, or permission denied) is not retried through the delivery
attempts: the processor records it at once as `database_refused`, with a
`refusal` naming the reason and the constraint, table or column (never row
values). HTTP answers `409`, or `500` for `permission_denied`. A unique,
foreign-key or exclusion violation gets one fresh transaction attempt first,
since a concurrent writer can cause one that current state no longer repeats.
Serialization failures, deadlocks and connection loss stay retryable.
Unauthenticated or denied callers must fail before durable admission.

Regressions cover identical replay, changed input, competing intents with an already
available result, and an identical public HTTP command reauthorized by a new gateway
instance. Packaged cross-owner replay and non-superuser PostgreSQL isolation still
require separate end-to-end evidence.
