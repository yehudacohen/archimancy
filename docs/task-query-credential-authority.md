# Task-query admission credential

A generated query receiver verifies task-query envelopes with
`ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET`, the same credential dependency used by the
workflow worker that signs them. Browser snapshot and subscription cursors continue
to use `ARCHIMANCY_CURSOR_SECRET`. A cursor signature does not grant workload admission
when these authorities use distinct keys.

Previously the receiver used its cursor key for both purposes. That happened to
match the Kubernetes Secret projection, but portable deployment correctly allocated
separate credential kinds. Real managed workflow reads consequently failed admission.
The repair declares the task-query dependency only for receivers with task query
bindings and uses it directly; it does not merge credentials in local assembly or
fall back to another signing authority.

Kubernetes generated resources retain the existing shared Secret reference used by
the worker, while exposing the explicit task-query environment projection on the
receiver. Existing Kubernetes key material does not change. Portable deployments
must project the same task-query credential into sender and receiver. Rebuild the
generated workloads together. No retained workflow, data or intent is reset by this
change, and an already failed execution remains failed until a supported explicit
recovery action is chosen.

The generated-boundary regression signs requests using the maintained task-query
runtime with distinct task-query and cursor keys. It checks successful scoped
admission, rejection of a cursor-key signature, and the generated dependency and
resource projection. Real packaged workflow/RLS qualification remains required.
