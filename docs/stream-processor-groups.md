# Stream processor groups

A named `processor.group` runs several stream handlers in one process, on Local
and on Kubernetes. Handlers without a group keep one process each.

```ts
changes.onEvent({ processor: { group: 'catalog-effects', concurrency: 2 } }, async function updateCatalog(event) {
  // Existing admitted callback work.
});
Item.on.create({ processor: { group: 'catalog-effects' } }, async function indexItem(created) {
  // Another handler in the same process.
});
```

## What a group shares and what each handler keeps

The compiler emits one artifact per group: a host entry plus each member's own
generated runtime (`members/<handler>/runtime.mjs`), in one image on Kubernetes
and one process on Local. The host starts each member in its own worker thread,
so each handler keeps its own module instances, runtime, store, consumer,
checkpoint, retry policy, concurrency and delivery window. Authority stays per
handler:

- Each member's variables carry its scope prefix in the group's environment
  (`applicationScopedEnvironmentName(applicationEnvironmentScope(nodeId), name)`
  from `@archimancy/deployment-contract`). The host hands each member its own
  variables under their plain names, plus every unscoped variable.
- On Local, each member gets its own database connection and login role
  (`environmentScopeIdentity` on the workload connection; the role is named for
  the member within its workload). Its role has only its own tables.
- On Kubernetes every member variable, including its database Secret reference and
  `ARCHIMANCY_PROCESSOR_CONCURRENCY`, is scoped.

A member whose thread ends (for example an uncaught error) is restarted with
backoff; the other members keep consuming and committing. The group's `/ready`
answers 200 only when every member is ready and lists each member's state and
restart count; `/live` answers while the host runs. A stop signal stops every
member, then the process.

Members run as one process, so they must agree on namespace, image, replicas,
enablement, resources, node selector and disruption policy. A disagreement
refuses with a diagnostic naming the group. Concurrency and the delivery window
stay per handler.

## Placement

On Kubernetes the group is one container. The Pod planner places it like any
worker artifact: compatible workers (groups or single handlers) share a Pod as
separate containers, up to eight per Pod; RBAC, extra networking, sidecars and
custom probes keep a dedicated Pod.

AWS profiles refuse `processor.group`; each stream processor is its own workload
there.

## Tests

`packages/compiler/test/stream-processor-group.vertical.test.ts` compiles two
grouped lifecycle handlers through the real compiler and Local lowering; with
`ARCHIMANCY_LOCAL_POSTGRES_TEST=1` it runs the generated group over PostgreSQL with a
role per handler and checks that one handler's failure leaves the other's
progress intact. `stream-worker-pool-emission.vertical.test.ts` covers the
Kubernetes artifact and placement.
