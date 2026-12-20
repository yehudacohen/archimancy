# Local HTTP and reactive context scope

The local supervisor maps `http-context` and `context` framework credential
dependencies to one retained `credential:framework:context` binding. HTTP still
receives `ARCHIMANCY_HTTP_CONTEXT_SECRET`; reactive workers receive
`ARCHIMANCY_CONTEXT_SECRET`. Each worker receives only its declared environment
names. Cursor, internal-operation and other credential kinds remain distinct.

This matches the generated Kubernetes configuration, where both context
environments refer to the same application context Secret/key. Relational change
visibility uses a keyed digest of the admitted owner scope. Giving the writer and
reader different keys makes committed changes invisible to live subscriptions
even when both snapshot and subscription HTTP requests succeed.

The local-plan regression checks the shared binding, one authority credential,
and exclusion of sibling environment names. Exact installed publication and live
view acceptance must still exercise the original public client journey.

Existing local installations may contain the obsolete `http-context` credential
and historical receipts/change records derived from it. This change does not
rewrite those records, discard retained volumes, or claim old cursor/operation
receipt compatibility. Retained upgrade qualification must check fresh snapshots,
new committed updates, and old operation identity behavior explicitly.

## Retained credential storage

The local supervisor retains previously generated credentials when a later plan
no longer references them. Removing a declaration is not credential revocation:
rollback and explicit migration may still need the original key. Only bindings
declared by the current plan are returned for runtime projection; retained keys
are not copied into public state, logs or unrelated worker environments. The
private store continues to use atomic mode-0600 writes.

This storage repair does not make context-key changes safe for durable mutation
identity. Upgrade replay qualification found a second publication effect because
HTTP invocation and command retention scopes included the changed context digest.
That admission defect remains a separate blocking source/runtime obligation.

## Durable command intent across context changes

Authenticated model command admission now reserves a context-independent intent
key in the same PostgreSQL transaction as the authorization receipt. The key
includes application, binding, model, target, idempotency key, and the canonical
principal identity (including issuer and subject). An advisory transaction lock
serializes competing context scopes; a unique index prevents two retained
admissions from claiming the same intent.

The existing context-specific command scope remains the result lookup boundary.
Reusing the same intent under a different context produces an admission conflict
before command publication or retained-result lookup. It does not return the old
context's result. A principal therefore cannot use a context change to reuse an
idempotency key for the same model target; distinct principals and identity issuers
remain separate. Same-context retries still require matching input and authority
evidence. An HTTP command gateway returns a generic `409 admission_conflict` for
this cross-context collision.

Historical inbox records are checked before reserving a new intent. Pending
historical admissions that have no inbox are checked by reconstructing the candidate
scope using their retained context digest. The brief historical JSON-string receipt
encoding is supported. Already duplicated historical scopes cause conflicts; the
repair neither removes their evidence nor claims to undo their effects.

Both native-model runtime migrations and compiled framework migrations add the
nullable intent-key column and its unique index without rewriting old scopes.
Run the maintained migration before starting the new command callers and workers.
Stop old writers during this upgrade: an old binary does not participate in the
new admission lock, so mixed-version concurrent writers are not a supported replay
safety guarantee. Keep original credentials and data for upgrade qualification.

Intent evidence follows existing command-admission and inbox retention. The guard
does not promise permanent deduplication after those records have been deliberately
expired. It also does not re-sign historical cursors or make old change visibility
compatible with a new signing key. Those paths need their own qualification.

The owning regressions exercise concurrent admission, unchanged versus changed
input, principal isolation, pending and completed historical receipts, an existing
duplicate, schema upgrade and database restart. Exact packed-consumer replay,
live-view compatibility and full application-authoring acceptance remain open.
