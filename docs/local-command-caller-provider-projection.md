# Local command caller provider projection

Generated workflow tasks that invoke model commands publish through the command
processor's event-log provider. Their database and workflow-engine bindings alone
cannot initialize that publisher. The workload provider resolver now includes the
exact owning event log when traversing a declared command handler, using the shared
`applicationCommandEventLogProvider` resolver already used by HTTP and query gateways.

This applies to declared command dependencies in tasks, agents, stream processors
and gateways. It does not walk arbitrary metadata, grant every event log to every
worker, or weaken unresolved/ambiguous authority checks. A caller with no command
dependency does not acquire event-log access through this rule.

The local-plan regression places an unrelated event log first in the graph and
verifies the workflow caller receives the second, explicitly owning provider's
loopback binding, stream and subject prefix. It also covers command-free exclusion
and conflicting processor ownership. The source change restores projection of an
existing compiled execution contract; it does not establish runtime acceptance.
The installed consumer workflow/startup and full application campaigns remain required.
