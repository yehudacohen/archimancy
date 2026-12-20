# Reentrant admitted read snapshots

A function-native query executes inside an admitted repeatable-read, read-only
snapshot. A helper may call `context.snapshot(database, handler)` again to obtain
that snapshot's retained change sequence. Same-context, same-database nesting
reuses the active transaction and sequence; it must not acquire a second copy of
the transaction-scoped change lock on another pooled connection.

The sequence is captured after the admitted change locks are acquired and before
executing the outer handler. PostgreSQL's repeatable-read snapshot and read-only
mode preserve that sequence/data relationship throughout nested reads. The lock
contract and admitted global/scoped change-stream selection are unchanged.

Reentrancy requires the same relational context instance, canonical registered
database and unchanged admitted-context digest. Another context instance, changed
authority, another database, or a callback retained after the enclosing snapshot
ends fails closed. A snapshot cannot begin inside a non-snapshot transaction.
`context.run` within an admitted snapshot reuses its read-only transaction, while
`context.transaction` rejects observable writes. Direct SQL writes remain subject
to PostgreSQL's read-only enforcement.

Reentrancy does not reauthenticate a user or cache admission across requests.
Query admission, output capability checks and subscription revocation retain their
existing boundaries. New requests require fresh admission and their own snapshot.

Handler failure unwinds the transaction and invalidates its reuse scope. The
real-PostgreSQL relational regression exercises nested identity/sequence, authority
denial, direct write rejection and successful reads after failure; the ordinary
vertical suite also checks cross-database and mutated-context rejection without
starting another transaction. Live tests require an explicitly selected disposable
database and must run as a non-superuser for meaningful RLS evidence.

Managed relational transactions also install `archimancy.principal.id` and
`archimancy.principal.causal_id` from the existing canonical admitted principal.
They use the same direct/service versus framework-execution causal attribution
rule as native commands. These settings record the actor; they do not admit a
principal or grant rights. Missing or malformed admitted principal values clear
both settings locally, preventing pooled actor reuse. A trusted scope value
cannot substitute for either actor setting; conflicting setting names refuse
before SQL. The repeatable-read isolation statement still comes first, and
same-snapshot nesting reuses the already installed actor. Generic change-stream
scope digests remain tied to data isolation rather than the writing actor.

The recording-adapter controls describe a source correction. They do not prove
real PostgreSQL RLS, generated gateway adoption or a consumer journey.
