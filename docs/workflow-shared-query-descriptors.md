# Shared workflow query descriptors

Several tasks in one workflow worker may call the same declared query under
different local aliases. The compiler emits one runtime catalog entry per query
identity, preserving every task alias and its existing principal binding. Query
authorization, owner scope, gateway audience, budgets and credentials do not change.

The source generator rejects a repeated public query ID whose graph identity or
rendered endpoint/schema/budget descriptor differs. It must not silently choose one
conflicting definition. The runtime continues rejecting duplicate catalog IDs.

An emitted-runtime regression constructs two task callers, reproduces the previous
startup failure, invokes both aliases through the actual query runtime and rejects
a conflicting endpoint. This proves compiler catalog construction, not full engine
execution. Exact packed expiry/review consumer qualification and maintained-source
integration remain required.
