# Native edit lifecycle events

A compiled native relational `Model.edit` uses the model's existing declared
`updated` and `deleted` v1 contracts. Workflow, HTTP, stream and local agent tool
transactions resolve those definitions from the application graph. They are not
application-authored outbox declarations and must not be recreated in consumer
callbacks merely to make observers see a committed edit. Missing native lifecycle
contracts fail before entering the edit rather than silently committing an unobservable
write; rebuild generated callers with the matching compiler/runtime cohort.

The shared PostgreSQL transaction stages one lifecycle event after a successful
edit callback: an update carries original/current values and sorted changed fields;
a deletion carries the original value and tombstone. The existing commit kernel
supplies the committed row revision. Model write, change log, lifecycle outbox and
retained callback result commit together. Handler or pre-commit authorization
failure rolls them back; duplicate delivery reads its retained result without
another write or event. Explicit domain events remain in the same transaction.

A callback with no value/status change preserves the target revision and produces
no target transition, history or change-log row. It still retains its callback
result and any separately declared effects under the original delivery identity.
Such an outcome can report a stale or rejected business decision without modifying
the row it inspected. Later retry uses the original identity and cannot turn that
retained result into a new execution.

This repair changes future compiled native edit execution. It does not synthesize
missing historical lifecycle events, reset successful rows, rerun old approvals or
establish a recovery policy for already completed transactions. Historical repair
requires a separately reviewed retained-identity and effect-deduplication protocol.
Exact package adoption and the original downstream observation journey remain
required acceptance evidence.
