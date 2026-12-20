# Canonical Agentic Start host capacity

The canonical Agentic Start profiles pass concrete sizing values to
`ApplicationHost.kubernetes`. They do not defer host sizing to an installation
profile expression. One maintained immutable table supplies the reviewed defaults:

| Profile | Replicas | CPU request | Memory request | CPU limit | Memory limit |
| --- | ---: | --- | --- | --- | --- |
| starter | 1 | 150m | 192Mi | 1 | 512Mi |
| developer | 1 | 150m | 192Mi | 1 | 512Mi |
| dedicated | 3 | 500m | 512Mi | 2 | 1Gi |
| external | 2 | 250m | 256Mi | 1 | 768Mi |

Profiles select the existing host implementation bindings. The typed host constructor
receives these ordinary non-secret values; there is no additional configuration
selector or required environment variable for default host capacity. An unknown
profile remains an error. No new public options or silent fallback are introduced.

Starter and developer continue sharing the same host implementation value with their
identical defaults. Dedicated and external retain their existing constructors, names,
namespaces and binding identities. Configuration digests change because concrete
sizing replaces expressions; that is not evidence of a retained deployment migration.

The compatible `agenticCapacity(application, profile)` API reads the same table for
its five host fields and preserves its existing selection behavior. Its other capacity
fields are unchanged. That compatibility API is not used to size canonical hosts.
This correction does not claim all legacy assembly, identity case metadata, workload
configuration or runtime admission has converged.

The owning regression constructs real Start profiles and projects their actual
application graph through `applicationDeploymentGraphForImplementationPlan`. It
checks all five fields, matching compatibility defaults, no hidden host selector,
unchanged semantic provider identity and failure for an unknown profile. Exact packed
consumer compilation and retained migration remain separate qualification gates.
