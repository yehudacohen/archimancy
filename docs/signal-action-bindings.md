# Retained signal action bindings

An action schema validates payload shape. It does not establish that a supplied request,
record or revision belongs to the pending review. Declare `actionBindings` on
`application.workflow.signal` when action fields must equal immutable issuance fields:

```ts
const Review = application.workflow.signal('record-review.v1', {
  input: type({ requestId: 'string', recordId: 'string', revision: 'string' }),
  actions: {
    approve: type({ requestId: 'string', recordId: 'string', revision: 'string' }),
  },
  actionBindings: {
    approve: { requestId: 'requestId', recordId: 'recordId', revision: 'revision' },
  },
});
```

Each map key is an action payload field; its value names an issuance input field.
The authored contract checks field names through TypeScript. Runtime metadata must
name declared actions and nonempty field names. Bound issuance fields must be present.
Values use canonical JSON equality and own properties; these are top-level field
bindings, not dotted paths or an expression language.

The store retains the normalized binding map with the issuance. PostgreSQL resolution
loads and locks that issuance and checks the payload in the same transaction before
consumption, action authorization, finalization or resolution replay. A mismatch raises
`ApplicationSignalInputValidationError`, leaves the wait pending and creates no terminal
outbox fact. A valid payload can subsequently resolve with the same request identity.
A later hydrated definition cannot remove a previously retained binding.

This supplements schema validation and current action authority. It does not grant a
reviewer access, validate the latest business record revision, or replace an atomic
publication precondition. The operation that applies an approved change must still
check its current authoritative revision and preserve the original causal owner.

Existing database tables gain an `action_bindings` JSONB column with an empty default.
Legacy issuances stay unbound; a deployment does not retroactively invent restrictions
for old waits. Changing a contract's binding semantics should use a new signal version.
Retained occurrence replay continues to use the original issuance metadata.
The compiler rejects handlers capturing the same signal ID with different binding
maps, including bound versus unbound definitions. Map key order is not significant.
Binding metadata is retained execution policy; it does not change action payload
shape or independently mint a new operation permission. Use a new signal version
for a semantic change instead of relying on an unchanged operation schema digest.

Owner coverage includes in-memory pending-wait and hydration tests, compiler signal
metadata serialization, and an opt-in real PostgreSQL regression covering store
recreation, failed finalization rollback and competing resolutions. Managed worker
restart, authenticated HTTP authority, exact packed downstream adoption and the full
consumer journey remain separate qualification obligations.
