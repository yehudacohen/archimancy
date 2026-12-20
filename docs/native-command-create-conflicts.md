# Native command create conflicts

A create command can encounter an existing identity that its admitted context
cannot read. Its initializer now targets the declared identity constraint with
`ON CONFLICT (...) DO NOTHING`. No inserted row becomes the existing durable
`targetExists` rejection before the application handler executes. The retained
rejection contains only the model and caller-supplied target key; no hidden row
contents or revision are read into the response.

Typed HTTP maps this specific task-operation rejection to `409 target_conflict`.
It does not map arbitrary processing failures or all database errors to conflicts.
Secondary unique constraints keep their existing semantics, and serialization or
deadlock failures retain transient classification. Non-create initialization keeps
its concurrency behavior.

Regressions cover native and document model identity conflicts, no handler/outbox
effect, and secondary-constraint/transient distinctions. The owned PostgreSQL
regression checks the actual identity-target statement with FORCE RLS. Complete
packaged HTTP replay/isolation/restart acceptance remains required.
