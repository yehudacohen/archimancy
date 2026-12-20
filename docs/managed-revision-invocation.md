# Model command revision preconditions

The conventional model command accepts optional invocation metadata separately
from its declared input:

```ts
if (!document.revision) throw new Error('An owning retained revision is required');
await Document.update(
  { identity: document.identity, patch: { title: nextTitle } },
  { expectedRevision: document.revision, idempotencyKey: requestId },
);
```

Use the revision returned by the owning model read. A DTO field or caller hash
is not a revision proof or authorization. The existing command executor locks
and reads its target, compares the revision, and returns its durable
`revisionConflict` rejection before invoking the authored `beforeCommit`
handler when the revision differs or the target is absent. Matching revisions
continue through that same handler, admission, policy and commit path.

An already completed idempotent command retains its existing durable replay
semantics. Reusing that intent replays its recorded outcome; changing a revision
in a retry does not create a new intent or reset counters. Use a new admitted
intent for a new attempted mutation.

The invocation metadata has only `expectedRevision` and `idempotencyKey`. Each
present value must be a nonempty string of at most 1024 UTF-16 code units.
Ordinary accessors, inherited fields, non-enumerable fields and unknown keys
are rejected. The new route snapshots and freezes those two fields. It does
not modify the command input schema, target binding or principal. This is
ordinary JavaScript validation, not a sandbox for Proxy traps.

The client command adapter, generated workflow command adapter and managed
model executor preserve the same precondition. A staged nested command retains
it in the durable outbox envelope; a compiler-proven synchronous nested command
passes it into the same locked kernel in the enclosing transaction. This does
not grant private SQL access or combine otherwise independent transactions.
Generated HTTP callbacks retain their admitted request idempotency key and
refuse a callback-supplied replacement key while accepting the revision.

An adapter must explicitly implement `executeWithOptions` to accept this route.
Legacy runtimes and single-input custom mutation callbacks reject nonempty
metadata rather than discarding it. Compiler-bound function-native handles
likewise require their maintained option-aware fallback outside a transaction.
A custom decorated JavaScript function retains its original function identity
and calling convention; decoration alone does not implement revision support.
Promoted Kubernetes resource creation retains that single-input decorated
contract; it does not advertise the relational command precondition.
Queries and runtime operations do not accept model revision preconditions.
The generated agent runtime currently has no option-aware command adapter and
therefore refuses this metadata before dispatch.

This is maintained source work. Inert adapter and command-kernel controls do
not establish real PostgreSQL concurrency, generated artifact intake, consumer
adoption or a serving latency result. Those qualifications remain separate.
