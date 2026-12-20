# Native selection-backed views

A synchronous `Model.view(contract, implementation)` that returns
`context.select(Model)` now uses the same selection capture and provider
materialization as a one-shot query. The emitted view returns bounded rows, not
the selection builder. Its graph still records `modelOperation.kind = view`, and
it retains the existing native live-query observation and authorization behavior.

Selection capture remains synchronous and pure. Async non-selection views keep
their callback path; queries keep their existing `onBatch` behavior. Capturing a
view selection does not add a batch-operation surface to the view.

Owner regressions check graph identity, materialized result and row budget, with
a selected-profile compiler fixture. Exact-package view snapshots, committed
updates, rollback invalidation and nested transaction/sequence still require
application acceptance evidence.
