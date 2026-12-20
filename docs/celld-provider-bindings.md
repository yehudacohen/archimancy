# Celld provider bindings

Celld runs actors on Kubernetes. Select its cluster, registry and object storage
through the application's profile. The accepted [provider-binding contract](rfp-v09-profiles-and-concrete-provider-bindings.md)
owns this authoring form; profiles select implementations and typed values carry
their dependencies.

## An Archimancy-owned operator

```ts
import {
  ActorRuntime, app, ContainerRegistry, KubernetesCluster, ObjectStorage,
} from '@archimancy/archimancy';

const application = app('actor-app', { namespace: 'actor-app' });
const cluster = KubernetesCluster.current({ namespace: 'actor-app' });
const registry = ContainerRegistry.local();
const objects = ObjectStorage.s3({
  bucket: 'actor-state', region: 'us-east-1', ownership: 'external',
  credentialsSecret: {
    apiVersion: 'v1', kind: 'Secret', namespace: 'actor-app', name: 'actor-state',
  },
});

application.profile('developer', profile => {
  profile.provide(ContainerRegistry, registry);
  profile.provide(ObjectStorage, objects);
  profile.provide(ActorRuntime, ActorRuntime.celld({ cluster, registry }));
});
```

Here the object store is an injected existing S3 installation. Its lifecycle and
credentials remain external. An owned storage implementation may instead be
selected through `ObjectStorage`; it must provide Celld's required S3 capability.
Omitting `stateStore` uses that selected binding. An explicit `stateStore` must
agree with the selected dependency; conflicting bindings fail before deployment.
Default and named capability bindings may explicitly alias the same selected
storage authority. Celld follows that authored sharing edge and verifies the
physical configuration and selected implementation provenance, including deferred
configuration. Equal implementation IDs without a sharing edge do not merge
independent stores; missing, cyclic or conflicting aliases fail before deployment.

Without an injected operator, TypeKro under Alchemy owns the operator bootstrap
and orders its readiness before the fleet. `ContainerRegistry.local()` requires
no Harbor installation. A Kubernetes Harbor registry is selected separately with
its typed TypeKro installation/dependencies; the actor binding does not install
or infer Harbor. Missing or conflicting selected dependencies are diagnostics.

Agentic Start's shared EKS profile binds the product bucket for workload-scoped
Pod Identity. Applications that need Celld select its cluster and its separate
S3 credential authority through an `aws-platform` assembly profile fragment.

## An externally owned operator

Use `CelldOperator.external` to identify an existing controller on the same
selected cluster. Its CRD and Deployment UIDs and immutable image come from the
installation's verified connection inventory.

```ts
import { CelldOperator } from '@archimancy/archimancy';

const operator = CelldOperator.external({
  cluster,
  crd: { name: 'celldfleets.celld.archimancy.io', uid: 'verified-crd-uid' },
  deployment: {
    namespace: 'celld-system', name: 'celld-operator',
    uid: 'verified-deployment-uid',
    image: `registry.example.test/celld/operator@sha256:${'a'.repeat(64)}`,
    replicas: 2, serviceAccountName: 'celld-operator',
  },
});

application.profile('external-operator', profile => {
  profile.provide(ContainerRegistry, registry);
  profile.provide(ObjectStorage, objects);
  profile.provide(CelldOperator, operator);
  profile.provide(ActorRuntime, ActorRuntime.celld({ cluster, registry, operator }));
});
```

Replace the illustrative UIDs and image with the existing installation's exact
identities. The selected graph contains one shared read-only Alchemy prerequisite
for this operator. It verifies the UIDs, current served CRD contract, immutable
controller image and current-generation controller readiness through the selected
operation-host Kubernetes connection. The fleet waits for this observation;
Archimancy does not create, adopt, update or delete the injected controller or CRD.

## Current limits and retained installations

Celld lowering currently supports `KubernetesCluster.current` with an explicit
operation context. `KubernetesCluster.external` routing fails closed; an ambient
context is not a substitute. Source and packed authoring checks do not establish
physical external-operator conformance or fleet recovery.

External injection does not make an older served schema compatible. An incumbent
with a different contract remains fenced. An owned retained installation requires
the exact admission and lifecycle handoff in the [infrastructure admission](rfp-v09-cluster-infrastructure-admission.md)
and [deployment-state migration](rfp-v09-application-plan-and-deployment-state-migration.md)
contracts. Readiness, an unchanged name, or a fresh installation cannot establish
that authority.

## Bounded observation and configured clusters

A selected `KubernetesCluster.current({ namespace: config.env('CELLD_NAMESPACE') })`
uses the existing explicit configuration materialization. The selected consumer,
implementation-plan edge and unresolved configuration identity must still agree;
a missing value or contradictory graph fails before effects.

External-controller read, diff and reconcile share a 30-second observation budget.
The Effect cancellation signal reaches both reads and the existing kubeconfig-aware
Node HTTP transport, cancelling sockets on interruption or timeout. This transport
was moved from the CLI into the Kubernetes provider package; CLI callers keep the
same helper and TLS behavior, including their existing unbounded proxy route.
Bounded observations reject a selected `proxyUrl` before any connection: the
installed SDK proxy agents cannot cancel a pending CONNECT or SOCKS handshake.
Bounded proxy support remains open; a proxied observation is never reported ready
and routing never falls back to a direct connection. Direct bounded requests
preserve CA/client certificate settings and do not load ambient kubeconfig. The Kubernetes client's exec-auth subprocess has no
cancellation hook; a timed-out credential subprocess may outlive the terminated
observation. Pre-minted operation-host credentials avoid that upstream limitation.

The provider-only `observationTimeoutMs` option must be positive and finite. It is
not another application deployment selector. These APIs remain experimental pending
physical authenticated conformance and retained recovery; see the generated public
contract inventory and explicit dispositions.

## Provider runtime alias migration

The September19 internal provider-runtime alias was restored to preserve older
locked cohorts. New source retires `@archimancy/archimancy/internal/provider-runtime`
in accordance with the accepted public-contract RFP. Use the existing
`@archimancy/archimancy/provider-extension-runtime` export; both previously selected the
same `application-provider-runtime` implementation and declarations. Provider
metadata remains at this extension boundary rather than the umbrella authoring root.

Older exact archives and their installed export maps remain immutable; this change
does not rewrite or upgrade them. Rebuild a consumer against the new exact package
set only after its imports use the supported extension and its supplier seam
regressions pass. Retained deployment state is not migrated by an import rename.

Each receiving consumer must qualify its source imports and installed provider
extension against the exact replacement package set, including a negative check
for retired imports. Consumers outside the reviewed migration cohort stay pinned
and require their own migration qualification. New archive adoption and original
service journeys remain separate acceptance gates.
