# Installed provider connection qualification

Copy `qualify-provider-connections.mjs` unchanged to an empty consumer with exact
reviewed package archives installed. Direct dependencies are `@archimancy/archimancy`,
`@archimancy/deployment-compiler`, `@archimancy/deployment-contract`, `arktype` and `drizzle-orm`. Resolve every transitive
Archimancy package to the same source cohort and verify installed files against those
archives. Run `bun --no-env-file qualify-provider-connections.mjs` and
`node qualify-provider-connections.mjs` from that consumer.

The fixture authors native and document models, a query, and a stream through
public exports. It verifies selected shared provider identity, immutable mapping,
rejection of a database exposed only as a private scheduler dependency, and a
replacement profile selecting a different concrete database without rewriting the
semantic consumer references. It runs local authoring and both Kubernetes-to-local
and local-to-Kubernetes profile selections.
It also checks explicit synthetic artifact membership, workload environment grouping,
immutable per-consumer origins, reorder determinism, and rejection of foreign
consumers or absent environment scopes. These artifact records exercise the public
contract; they are not emitted worker or operational admission evidence.
It starts no resources and exercises no endpoints or credentials. This does not
qualify runtime access, deployment readiness, retained migration, or CLI startup.
