# Local runtime listener ports

The local supervisor allocates a distinct TCP port to each generated workload.
Generated agents bind `ARCHIMANCY_HTTP_PORT`; workflow worker health servers bind
`ARCHIMANCY_HEALTH_PORT`. If the corresponding variable is absent, each uses its
compiled deployment port. Explicit invalid values fail startup before listening;
valid ports are integers from 1 through 65535.

The workflow gateway retains its separate `ARCHIMANCY_WORKFLOW_GATEWAY_PORT` binding.
Worker health uses `/live` and `/ready`; agent health uses its existing routes.
A running process or web liveness response does not establish dependency readiness.
Local acceptance must probe the actual aggregate readiness endpoint after consuming
rebuilt compiler artifacts. Compiler regressions execute emitted binding code for
assigned ports, absent overrides, and invalid values.
