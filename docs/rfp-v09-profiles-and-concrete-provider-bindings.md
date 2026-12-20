# RFP: Profiles and Concrete Provider Bindings

**Status:** Accepted for implementation; architecture frozen on 2026-08-30

**Audience:** Archimancy maintainers, application authors, provider authors, deployment/runtime owners,
Start authors, documentation maintainers, and release engineers

**Revised:** 2026-08-30

**Target:** Archimancy v0.9 public vocabulary freeze and bounded AWS/Kubernetes golden-profile parity

**Depends on:** Capability DI, qualifications, provider resolution, `ApplicationPlan`, external capability
bindings, typed configuration and Secrets, deployment implementation boundaries, runtime-access inference,
and lifecycle ownership

**Unblocks:** One coherent assembly experience for local, Kubernetes, AWS, external, and mixed-provider
applications without target, placement, substrate, or installation abstractions in application source

## Implementation progress

The target-free authoring and immutable planning vertical is implemented on the v0.9 branch:

- `application.profile(name, callback)` binds inspectable capability implementations without an
  installation discriminator or deployment target;
- direct bindings derive identity from the semantic capability binding, while `.identified(name)` is the
  explicit refactor-stability escape hatch;
- recursive private dependencies, reuse, guarantees, lifecycle, readiness, migration, maturity, evidence,
  and configuration-source metadata lower into `ApplicationImplementationPlan`;
- the compiler emits every authored profile in a versioned, digest-bound
  `application-implementation-plans.json` artifact;
- deployment selects exactly one plan for the installation profile and rejects missing, ambiguous, or
  tampered plan artifacts before infrastructure mutation.
- finite Jobs now require the experimental `JobRuntime` capability; validated `local`, `kubernetes`, and
  `aws` constructors participate in the same provider graph and profile planning algebra rather than
  branching inside the Job declaration;
- `AWS.account(...)` and `KubernetesCluster.current()`/`.external(...)` are typed, Secret-safe reusable
  configuration values, while `Queue.jetStream()`/`.sqs()`, `FiniteExecutionHost.kubernetes()`/`.aws()`,
  `JobResultStore.postgres()`, and `Scheduler.postgres()` form the first complete typed private dependency
  graph beneath a semantic provider.
- `HarborInstallation.typekro(...)` and `.external(...)` can be bound once and injected into multiple
  `ContainerRegistry.harbor(...)` projects. Owned installation intent lowers through TypeKro; an existing
  installation retains external lifecycle authority. The selected graph retains the exact installation,
  project, credential and artifact dependencies. Profile-selected PostgreSQL bindings also reach durable
  stream declarations without a second database selector.
- The Alchemy backend now accepts the selected external Harbor installation reference only for a
  managed project whose installation, endpoint and administrator Secret match that reference. It
  materializes no external installation resource. This is source plan coverage, not physical Harbor
  reconciliation or image publication and pull evidence.

The owned Harbor bootstrap candidate accepts `HarborInstallation.typekro({ ...spec,
credentials: { kind: 'generated' } })`. This explicit policy lowers administrator and
component credentials into the existing retained Alchemy generated-Secret resources,
with readiness edges to the selected TypeKro installation. Omission preserves injected
Secret references. No credential bytes enter the implementation plan, generated
TypeKro artifacts or Alchemy output. The pinned official Harbor chart requires
16-character ASCII component/encryption keys; the separate `fixedLengthKey` generation
contract meets that protocol constraint and cannot replace a password/token contract.
Passwords retain the existing 192-bit minimum. The registry bcrypt entry derives from
its exact sibling password, rejects bcrypt truncation and needs no host command.
Injected infrastructure Secrets and generated credential references cannot collide or
be redirected by chart overrides.

The same owned installation accepts `dependencies: { objectStorage: binding }`,
where `binding` is returned by the ordinary token-inferred
`application.provide(RegistryObjects, ObjectStorage.rookCeph(...))`. Its selected
profile must bind that same qualified ObjectStorage implementation. The existing
Harbor S3 `storage` parameters must match the selected bucket, region and endpoint;
its `existingSecret` names the owned Harbor projection, not the external OBC
Secret. The compiler preserves the existing claim-to-projection-to-installation
readiness edges. TypeKro reads the exact OBC Secret as an external observation and
owns only its Harbor-shaped projection; no credential bytes enter serialized
plans or outputs. Missing or empty source credentials fail before target mutation.
Chart overrides cannot redirect the selected bucket, endpoint, credential Secret,
storage backend or transport/trust settings. Matching overrides remain supported.
Generated-Secret observation validates retained protocol key lengths and the
htpasswd username, work factor and exact sibling password without replacing an
external Secret. An explicit complete host-environment rotation materializes the
password and its derived values together while preserving retained random keys;
unchanged observation preserves the existing bcrypt entry and does not rotate it.
Existing S3/RGW connections continue to use the explicit TypeKro storage and
Secret parameters without claiming their lifecycle. This is a candidate contract:
complete public-path qualification, independent review, exact consumption and
physical bootstrap/rotation/recovery remain open.

Remaining provider-constructor coverage, runtime-adapter target parity, and deployment migration qualification remain subsequent
implementation phases. Deployment-state mutation remains blocked until the exact released v0.7.1 baseline
is recorded.

## Executive summary

Profiles and deployment targets currently overlap. Attempts to resolve that overlap with installation,
placement, or substrate abstractions merely move the same physical vocabulary into new framework nouns.
The application already has a stronger source of truth: typed dependency injection.

This RFP makes a **profile the sole optional assembly-policy selector**. Each profile binds semantic
capabilities directly to concrete provider implementations. Provider constructors accept their own typed
account, region, cluster, endpoint, configuration, and Secret bindings. Those implementations contribute
runtime adapters, infrastructure, readiness, lifecycle, guarantees, and evidence.

Every provider dependency seam supports the applicable ownership choices. A concrete binding may declare
resources that Archimancy owns through Alchemy or TypeKro, or inject an existing installation through a
typed, data-source-style connection containing its endpoint, identity and Secret references. The selected
graph distinguishes owned resources from external references, preserves dependency and readiness edges,
and grants no create/delete authority over an external installation. Neither choice becomes an ambient
singleton or a profile-independent target. Existing database, registry, storage, queue and telemetry
connections must retain this option wherever their provider contract supports external service use.

Operation-host payment credentials follow the selected callable provider runtime.
An inactive installation example does not authorize a generated Secret or a
workload credential projection. The compiler uses the existing neutral runtime
environment resolver to match Secret identity, namespace and individual keys;
it emits only the keys actually required by that binding and uses its actual
provider consumers. Key-to-provider-to-workload correspondence remains intact:
a shared Secret may collect required keys, but each workload receives only its
selected bindings' keys. Generation and placement use the same selected profile;
the legacy installation profile cannot reselect a callable runtime. Kubernetes
emission and local startup/rebuild pass their existing selected profile through
credential discovery, including after graph configuration materialization. Local
simulated payments require no Stripe credentials.
The pre-assembly Stripe compatibility path retains its existing projection until
its documented migration. Source checks do not establish physical qualification.

The framework then emits the actual physical plan. It does not introduce a global target, a placement
layer, a substrate enum, or an application-authored installation object between DI and physical resources.

```ts title="src/profiles.ts"
const aws = AWS.account({
  region: config.env("AWS_REGION"),
  credentials: secret.env("AWS_CREDENTIALS"),
});

const actorCluster = KubernetesCluster.external({
  endpoint: config.env.url("ACTOR_CLUSTER_ENDPOINT"),
  credentials: secret.env("ACTOR_CLUSTER_CREDENTIALS"),
});

application.profile("production", profile => {
  profile.provide(PrimaryDatabase, Database.auroraPostgres({ account: aws }));
  profile.provide(JobRuntime, JobRuntime.aws({ account: aws }));
  profile.provide(ObjectStorage, ObjectStorage.s3({ account: aws }));
  profile.provide(ActorRuntime, ActorRuntime.celld({ cluster: actorCluster }));
  profile.provide(AnalyticsDatabase, Analytics.externalClickHouse({
    endpoint: config.env.url("CLICKHOUSE_ENDPOINT"),
    credentials: secret.env("CLICKHOUSE_CREDENTIALS"),
  }));
});
```

That binding graph already says everything necessary. The plan may contain Lambda, Aurora, S3, TypeKro
compositions, a Celld fleet, and an external ClickHouse endpoint without asking the user to classify the
application as AWS, Kubernetes, hybrid, or anything else.

## Existing functionality that must not be duplicated

| Capability | Existing boundary to reuse |
| --- | --- |
| Semantic requirements | Canonical application graph |
| Provider selection | Typed capability DI and qualifications |
| Assembly alternatives | Existing profile concepts |
| Provider configuration | Typed provider constructors, config bindings, and Secret bindings |
| Physical plan | `ApplicationPlan` |
| Deployment state/lifecycle | Alchemy |
| Kubernetes resources | TypeKro through its Alchemy integration |
| Managed non-Kubernetes resources, including local containers, volumes, and processes | Native or focused Alchemy resources |
| Runtime authority | Inferred runtime access and receipts |
| Provider truth | Maturity and conformance evidence |

This RFP does not add a second provider resolver, generic environment object, string-based target switch,
placement engine, or infrastructure graph.

The maintained Agentic Start pack exposes its Developer object-storage selection
through `agenticProfilesWith({ developerObjects: context => implementation })`.
This returns the existing concrete `ObjectStorage` implementation to the pack's
ordinary `profile.provide(...)` declarations; it is not a separate resolver.
The default and `primary` bindings and Celld `state-store` dependency reuse the
same value. A Rook/Ceph claim uses `ObjectStorage.rookCeph(...)`; an existing RGW
connection uses `ObjectStorage.s3(...)` with external lifecycle and explicit
endpoint, bucket and Secret parameters. Starter and local storage are unaffected,
and duplicate profile-fragment authorities continue to fail. Omission preserves
the compatibility default and does not qualify it as a Ceph deployment.

```ts
application.include(agenticProfilesWith({
  developerObjects: context => ObjectStorage.rookCeph({
    cluster: KubernetesCluster.current({ namespace: context.namespace }),
    name: `${context.application}-objects`,
    namespace: context.namespace,
    bucket: `${context.application}-objects`,
    endpoint: "http://rook-ceph-rgw-application-store.rook-ceph.svc:80",
    credentialsSecret: {
      apiVersion: "v1", kind: "Secret", namespace: context.namespace,
      name: `${context.application}-objects`,
    },
    storageClassName: "ceph-bucket-retain",
    retention: "retain",
  }),
}));
```

The referenced Rook platform and bucket StorageClass must be explicitly owned
or injected through TypeKro before claim effects. The example names are injected
connection parameters, not a discovery or adoption of a retained installation.
Planning is distinct from live bucket, Secret, application and recovery proof.
The existing `ObjectStorage.rookCeph({ retention: "retain" })` lifecycle applies
also to its lowered claim: the selected Alchemy graph retains that claim and
its application-owned workload namespace. Explicit `"delete"` permits claim
cleanup under deployment authority. A bucket StorageClass reclaim policy is a
separate TypeKro dependency and is not changed or inferred by this binding.
Legacy direct-provisioned S3 configurations without retention keep their existing
claim deletion behavior; they do not establish the retained Rook contract.

The local supervisor may run an Alchemy resource's effect on the developer's
machine, but it does not own a parallel infrastructure graph or lifecycle
lease. Selected local resources contribute stable Alchemy identities,
dependency edges, typed endpoint/Secret bindings, and recoverable state in the
same `ApplicationPlan` as other selected providers. A plan projection marked
`alchemy: true` is not evidence of Alchemy ownership when Docker or process
effects still execute under independent supervisor state. Existing retained
supervisor resources require the accepted single-authority migration handoff
before Alchemy can take ownership.
The legacy local graph now records `alchemy: false` for supervisor-owned
projections, and the Alchemy backend refuses to materialize such nodes. This
reports the gap accurately; it does not implement the required local resources
or authorize an effectful handoff.

## Problem statement

The current vocabulary can ask developers to select a profile and a target. The proposed correction then
risked introducing profile, installation, placement, substrate, execution host, and contributor as public
concepts. Most of those are facts already contained by provider resolution and physical resources.

### A target conflicts with DI

```bash
archimancy deploy --profile dedicated-kubernetes --target aws
```

No precedence rule can make this coherent. Typed provider bindings should remain authoritative.

### A placement API recreates target selection

```ts
profile.placement(AWS.serverless());
profile.placement(Kubernetes.on(cluster));
```

This is a multiple-target API under a different name. It adds an intermediate decision layer between the
provider binding and the physical plan.

### A substrate enum repeats provider facts

An Aurora provider is an AWS implementation. A Celld provider configured with a Kubernetes cluster uses
that cluster. An external ClickHouse provider owns nothing. Requiring a second
`"aws" | "kubernetes" | "external"` classification can drift from the implementation that matters.

### Installation authoring duplicates deployment state

Alchemy already requires stable state identity. The CLI and deployment state need a concrete deployment
name, but application source does not need `application.installation(...)` merely to repeat profile,
credentials, and region configuration.

## Canonical concepts

| Concept | Public meaning |
| --- | --- |
| Capability | The semantic dependency application behavior consumes. |
| Provider implementation | The concrete runtime and optional infrastructure implementation satisfying a capability. |
| Provider configuration | Typed provider-native account, cluster, endpoint, config, and Secret bindings passed to an implementation constructor. |
| Profile | An optional named bundle of provider bindings and assembly policy. |
| Deployment name | Operational identity selecting persisted deployment state; not application semantics. |
| Physical plan | The actual resources, runtime hosts, external bindings, lifecycle, and evidence derived from selected providers. |

The following are not new public application concepts:

- global deployment target;
- placement;
- substrate;
- application-authored installation;
- generic cloud environment;
- target adapter selected independently of providers.

Words such as AWS, Kubernetes, Lambda, pod, and external remain valid descriptions of actual physical plan
nodes and evidence. They do not become an additional selection system.

## Normative decisions

1. Typed provider bindings are the sole authority for implementation selection.
2. Profiles are the sole optional user-facing assembly-policy selector.
3. Applications with one assembly may use unconditional `application.provide(...)` and need no explicit
   profile declaration.
4. `--target` is removed from the canonical CLI before 1.0 and cannot override provider bindings.
5. `profile.placement(...)`, public substrate enums, and `application.installation(...)` are not introduced.
6. Provider implementations accept their own typed configuration and Secret bindings directly.
7. Reusable provider configuration is an ordinary typed TypeScript value such as `AWS.account(...)` or a
   `KubernetesCluster.current()`/`.external(...)` implementation value, not a generic framework
   environment abstraction.
8. Configuration objects contain references to typed config and Secret sources, never eagerly resolved
   Secret values.
9. Provider credentials do not enter callback closures or application contexts. The deployment provider
   and runtime host resolve Secret bindings at their authorized boundaries.
10. A typed provider configuration may be shared by multiple implementations without becoming an
    application capability merely because it exists.
11. When application behavior genuinely requires a low-level provider capability, it must be explicitly
    provided and its portability cost is plan-visible.
12. Provider resolution emits the actual runtime adapter, deployment contributor, physical resources,
    lifecycle, guarantees, maturity, evidence, and rejected alternatives.
13. Provider implementations may internally select among qualified physical hosts, such as Lambda versus
    Fargate, only when they preserve the semantic execution envelope and explain the decision.
14. Cross-provider network, identity, Secret, latency, data-egress, and lifecycle requirements are
    validated from the resulting physical graph before mutation.
15. The deployment implementation invariant remains absolute: Kubernetes API resources use TypeKro
    through Alchemy; non-Kubernetes managed infrastructure uses native or focused Alchemy resources;
    external implementations contribute no infrastructure.
16. Changing provider identity, account, region, cluster, endpoint, lifecycle owner, or state authority is
    a plan-visible migration unless compatibility evidence proves otherwise.
17. A deployment name identifies operational state and receipts. It never changes provider selection.
18. A provider implementation may depend on other typed capability implementations or capability
    references. Recursive implementation composition is canonical across every framework building block.
19. Passing an implementation value creates a private or reusable implementation dependency; passing a
    capability reference consumes the implementation selected for that separately bound capability.
20. Nested dependencies never become application-visible capabilities or grant transitive runtime
    authority unless they are also explicitly provided and used.
21. Profile provider provenance is established at trusted application authoring and discovery boundaries.
    Lowered or serialized graph fields cannot authenticate their own provenance. Maintained compiler
    projections may inherit a current module-private owner grant by object identity; deserialized graphs
    require fresh trusted discovery and fail closed when passed directly to profile-backed consumers.
22. Physical lowering retains canonical profile provenance only on qualified provider-selection nodes. The
    compiler binds the selected plan variant to the exact derived graph identity and carries that private
    grant through maintained projections; concrete credentials must match the selected canonical branch.
23. Trusted compiler recapture of the same source graph identity is idempotent only while its canonical
    provider provenance is unchanged. A selector, Profile, branch, configuration or Secret-reference change
    advances that source identity's private generation and revokes every previously granted physical and
    derived graph. Only current-generation maintained projections may reach profile-backed consumers.

Implementation note, September 28: the deployment compiler provisions an
installation-sourced AI credential only when the selected concrete AI binding
references that same Secret name, key and namespace. A credential-free override
does not inherit an installation's inference credential. Concrete generated
workloads retain their model-specific references instead of receiving a shared
installation credential projection; the explicit legacy provider selector keeps
its compatibility concretization until migration. This source behavior still
requires exact downstream adoption and public service qualification. A managed
Envoy gateway consumes upstream backend credentials at its own infrastructure
boundary. Generated application callers use the gateway endpoint and do not
inherit backend keys or access requirements. The generated Secret must precede
the selected gateway through its existing provider dependency edge. An external
backend (`provision: false`) retains its exact named workload credential contract.

## Public profile surface

Unconditional assembly remains concise:

```ts title="src/application.ts"
const database = Database.externalPostgres({
  url: secret.env("DATABASE_URL"),
});

application.provide(PrimaryDatabase, database);
```

Applications with multiple supported assemblies use profiles:

```ts title="src/profiles.ts"
application.profile("development", profile => {
  profile.provide(PrimaryDatabase, Database.postgres.local());
  profile.provide(JobRuntime, JobRuntime.local());
});

application.profile("production", profile => {
  const aws = AWS.account({
    region: config.env("AWS_REGION"),
    credentials: secret.env("AWS_CREDENTIALS"),
  });

  profile.provide(PrimaryDatabase, Database.auroraPostgres({ account: aws }));
  profile.provide(JobRuntime, JobRuntime.aws({ account: aws }));
});
```

`application.profile(name, configure)` is an application-owned assembly registrar. Its callback has the
same typed binding semantics as application assembly:

```ts
interface ApplicationProfileBuilder {
  provide<T>(token: CapabilityToken<T>, implementation: CapabilityImplementation<T>): void;
  include(fragment: ApplicationProfileFragment): void;
  qualify(qualification: ProviderQualification): void;
  defaults(defaults: ProviderResolutionDefaults): void;
}
```

`profile.provide(...)` is the conditional profile-scoped form of `application.provide(...)`, not a second
DI system. Unconditional bindings form the base assembly. A selected profile may supply only explicitly
profile-owned bindings. Duplicate binding authorities fail with source-attributed diagnostics rather than
implicit precedence.

Reusable profile fragments are context-free typed values:

```ts
export const ProductionSafety = profileFragment("production-safety", profile => {
  profile.defaults({ retention: "retain", deletionApproval: "required" });
  profile.qualify(ProviderEvidence.production());
});
```

Fragments do nothing when imported. Inclusion is explicit; cycles and conflicting authorities fail closed.

## Concrete provider configuration

Provider constructors own their configuration schema and validate it before planning:

```ts
const aws = AWS.account({
  accountId: config.env("AWS_ACCOUNT_ID"),
  region: config.env("AWS_REGION"),
  credentials: secret.env("AWS_CREDENTIALS"),
});

const cluster = KubernetesCluster.external({
  endpoint: config.env.url("KUBERNETES_ENDPOINT"),
  credentials: secret.env("KUBERNETES_CREDENTIALS"),
  namespace: config.env("ACTOR_NAMESPACE"),
});

profile.provide(JobRuntime, JobRuntime.aws({
  account: aws,
  memory: "2Gi",
  maximumDuration: "20m",
}));

profile.provide(ActorRuntime, ActorRuntime.celld({ cluster }));
```

Provider-native configuration values are immutable, serializable references with stable identity and
Secret-safe provenance. They may contain:

- config bindings and validated non-secret literals;
- Secret bindings and expected Secret contracts;
- account, region, project, subscription, or cluster identity;
- endpoints and TLS trust references;
- provider sizing, durability, retention, and lifecycle policy;
- references to other typed provider configurations.

The transitional CLI derives one AWS or Kubernetes deployment connection from provider metadata,
including for headless profiles. That global-family dispatch is an implementation limitation, not the
canonical assembly contract. Convergence replaces it with each concrete implementation's contributor,
typed connection and physical dependencies. A workflow-only, operator-only or batch-only application
must not declare a fictitious `ApplicationHost`. Mixed-provider plans validate their actual network,
identity and lifecycle requirements; they do not require a new target or installation selector.

The preliminary CLI family check reuses trusted isolated selected discovery;
it no longer compiles operator artifacts solely to read their plan catalog.
It preserves selected-host precedence and the sole-family headless fallback,
failing on missing selection, required configuration, discovery failure or
ambiguity. The final production compilation and canonical deployment/state
admission remain mandatory. This source improvement neither makes global-family
dispatch canonical nor qualifies complete mixed-provider or retained execution.

They must not contain resolved credentials, ambient SDK clients, live sockets, process-global mutation, or
unbounded provider-private objects.

The public callback receives the semantic capability client, not provider configuration:

```ts
await ObjectStorage.put(key, contents);
```

It does not receive `context.awsCredentials`, kubeconfig, or a database URL unless the application
explicitly requested the corresponding low-level capability.

### Server-private runtime configuration

An implementation that constructs an opaque server client may declare named,
typed `config.env(...)` references alongside its exact Secret-key and
transactional-database dependencies.  The selected workload resolves those
references only at startup; the application graph, plan, generated browser
bundle and callback closure retain the reference and type, never the resolved
endpoint or Secret value.  This is provider-native configuration, not a
generic environment object or another profile/target selector.  Missing or
invalid required configuration fails workload readiness before the provider
is injected.

For a Kubernetes managed workload, a private `config.env(...)` reference may
name an exact non-secret ConfigMap key with
`{ kubernetes: { configMapKeyRef: { name, key, namespace } } }`. The compiler
projects that key into the selected HTTP or workflow workload environment;
the application graph retains only its source identity. A required private
reference without a Kubernetes projection fails compilation before any
deployment effect. A named namespace must equal the selected workload
namespace. Dynamic profile branches use optional Kubernetes lookups so an
inactive branch cannot prevent Pod creation; selected runtime validation
still fails readiness if its required key is absent or invalid. This source
reference does not claim ownership of the ConfigMap or create its contents.

For a provider with validated non-secret literal policy, the private constructor
may also receive `parameters` from its typed provider constructor. These bytes
must equal the selected implementation's canonical configuration; a mismatch
fails during authoring. The compiler carries only the selected policy to the
managed workload and does not read an ambient environment or serialize an
authoring-time client. `parameters` must be a plain, dense, accessor-free JSON
object. Secret values and live clients remain in their dedicated private
dependency projections, never in literal parameters.

The generated workload mounts each selected Secret key read-only and reads it
only during selected-provider construction.  A missing, blank, rotated, or
revoked projection is fail-closed: the workload never becomes ready, or exits
to be restarted before it can continue serving with a stale private client.
The same rule applies to a selected PostgreSQL connection Secret. Profile
materialization carries the selected `Database.postgres` cluster and exact
Secret name/key/namespace into each provider-backed model, query and stream
connection while preserving its declared environment slot; it never resolves a
connection URL. An explicitly authored connection Secret must be Kubernetes
`v1`, kind `Secret`, and have a non-empty name; malformed explicit authority
fails closed rather than falling back to the managed `<cluster>-app`
convention. That convention applies only when no connection Secret was authored.
HTTP/native and workflow workers use this one lowering; browser
bundles and public handles cannot receive these values. A physical runtime that
cannot project the declared read-only Secret files is unsupported until its provider binding adds
an equivalent, reviewable projection -- ambient host environment fallbacks are
not a substitute.

Profile packs that promote a selected database to a public Drizzle handle must
also retain the exact qualified provider binding for server-private consumers.
The binding is the authority for read-only database projection; reconstructing
one from the public handle or substituting a sibling database is not allowed.

## Semantic declarations versus implementation assembly

This algebra does not turn every application primitive into `application.provide(...)`. Models, Jobs,
workflows, actors, projections, streams, queries, routes, and reconciler registrations declare semantic
application behavior through their canonical function-native or handle-owned APIs. `application.provide`
and `profile.provide` only bind replaceable capabilities used to execute or support that behavior.

Likewise, `OperatorRuntime.distributed(...)`, `JobRuntime.aws(...)`, or
`ApplicationHost.kubernetes(...)` construct implementation values; they do not register domain behavior.
The distinction is:

```text
semantic declaration  -> what the application means and owns
implementation value  -> how one capability is satisfied
provide                -> which implementation satisfies a top-level capability in this assembly
dependency edge        -> which lower-level implementations satisfy a higher-level implementation
```

Application-owned registrars may be lexically aliased for concise source, such as
`const workflow = application.workflow`. That registration rule is independent of dependency injection
and must not be used to justify provider-specific `application.*` methods.

## Composable implementation values

Every maintained provider constructor returns a typed implementation value. Higher-level implementations
may accept those values or references to separately bound capabilities:

```ts
type ImplementationDependency<TCapability> =
  | CapabilityReference<TCapability>
  | CapabilityImplementation<TCapability>;

interface CapabilityImplementation<TCapability> {
  readonly identity: CapabilityImplementationIdentity;
  readonly capability: CapabilityContractReference<TCapability>;
  readonly dependencies: readonly CapabilityImplementationDependency[];
  readonly configuration: ProviderConfigurationProvenance;
  readonly guarantees: readonly SemanticGuaranteeReference[];
  readonly runtimeAdapter: RuntimeAdapterReference;
  readonly deploymentContributor?: DeploymentContributorReference;
  readonly readiness: ReadinessObserverContract;
  readonly lifecycle: LifecycleClassification;
  readonly migration: ProviderMigrationContract;
  readonly evidence: ProviderEvidenceReference;
}

interface CapabilityImplementationDependency {
  readonly slot: string;
  readonly requirement: CapabilityRequirementReference;
  readonly input:
    | { readonly kind: "implementation"; readonly identity: CapabilityImplementationIdentity }
    | { readonly kind: "capability-reference"; readonly capability: CapabilityReference<unknown> };
  readonly visibility: "private" | "explicitly-provided";
}
```

The public TypeScript types preserve the exact capability and guarantee requirements for every dependency
slot. An analytical database cannot satisfy a transactional state-store slot merely because both expose a
query method. A development-only scheduler can typecheck as a scheduler implementation while production
qualification rejects its evidence.

### Integrated versus assembled implementations

One semantic runtime may have integrated and assembled implementations:

```ts
const cluster = KubernetesCluster.external({
  endpoint: config.env.url("KUBERNETES_ENDPOINT"),
  credentials: secret.env("KUBERNETES_CREDENTIALS"),
});

const kubernetesOperator = OperatorRuntime.kubernetes({ cluster });
```

or:

```ts
const database = Database.auroraPostgres({ account: aws });
const scheduler = Scheduler.eventBridge({ account: aws });

const distributedOperator = OperatorRuntime.distributed({
  database,
  scheduler,
});
```

Both values satisfy `OperatorRuntime`. `Resource.on.reconcile` and managed-model callbacks do not change.
The integrated Kubernetes implementation internally supplies watches, queues, leases, status, finalizers,
and resync. The assembled implementation proves equivalent guarantees through its database and scheduler
dependencies.

### Inline, shared, and exposed dependencies

An inline implementation dependency is provisioned and available to its parent implementation but is not
automatically visible to application callbacks:

```ts
profile.provide(
  OperatorRuntime,
  OperatorRuntime.distributed({
    database: Database.auroraPostgres({ account: aws }),
    scheduler: Scheduler.eventBridge({ account: aws }),
  }),
);
```

Reusing the same implementation value creates one implementation node with multiple consumers:

```ts
const database = Database.auroraPostgres({ account: aws });

profile.provide(PrimaryDatabase, database);
profile.provide(
  OperatorRuntime,
  OperatorRuntime.distributed({
    database,
    scheduler,
  }),
);
```

The same rule applies when several higher-level runtimes share one infrastructure implementation:

```ts
const cluster = KubernetesCluster.current();
// harborInstallation is an explicit TypeKro Harbor installation dependency.
const registry = ContainerRegistry.harbor({
  installation: harborInstallation,
  project: "application",
  management: { secretNamespace: "application" },
});

profile.provide(
  ApplicationHost,
  ApplicationHost.kubernetes({ cluster, registry }),
);
profile.provide(
  OperatorRuntime,
  OperatorRuntime.kubernetes({ cluster }),
);
profile.provide(
  ActorRuntime,
  ActorRuntime.celld({ cluster, registry }),
);
```

The plan contains one cluster node and one registry node with three consumer paths. Each consumer receives
only its declared provider-internal operations; sharing the cluster does not merge field ownership, and
sharing the registry does not grant image-push authority to the application host or actors.

Every target adapter preserves that physical identity. In particular, the local supervisor follows a
default or qualified provider alias to its canonical implementation, starts one retained provider
resource, and projects that authority's endpoints and credentials to workloads that refer to any of its
logical bindings. Missing targets, alias cycles, interface mismatches, and divergent physical
configuration fail closed before startup.

Passing a capability reference consumes the separately selected binding and is preferable when the
dependency is part of public application assembly:

```ts
const ControlDatabase = TransactionalDatabase.named("control");

profile.provide(ControlDatabase, database);
profile.provide(
  OperatorRuntime,
  OperatorRuntime.distributed({
    database: ControlDatabase,
    scheduler,
  }),
);
```

The resolver does not structurally deduplicate two independent factory calls merely because their
configuration matches. Reusing one implementation value or referencing one capability is the authored
sharing signal. Explicit provider-native naming may supply stable identity where reuse crosses module or
generated-artifact boundaries.

### Deterministic implementation identity

Runtime object identity may help one compiler evaluation recognize reuse, but it is never persisted
identity. Every implementation node receives one deterministic authored identity by these rules:

1. A separately provided implementation derives identity from application identity, capability-token
   identity, provider constructor identity, binding/declaration provenance, and explicit provider-native
   name when one exists. The selected profile is recorded as decision provenance but is not itself part of
   lifecycle identity.
2. A named implementation value uses its explicit stable ID within the provider/capability identity
   domain. Duplicate IDs with incompatible configuration fail.
3. An unnamed value assigned to one statically discoverable declaration derives identity from its module
   provenance and declaration binding. Reusing that declaration preserves one node and every consumer
   edge.
4. An inline unnamed dependency derives identity from its parent implementation identity and typed
   dependency-slot path.
5. A capability reference resolves to the identity of the separately provided implementation; the
   reference does not create another node.
6. If aliasing, dynamic construction, module indirection, or serialization prevents the compiler from
   proving one declaration, shared lifecycle requires an explicit stable implementation ID. The compiler
   does not guess from equal configuration.

The compiled graph serializes implementation ID, identity version, provider constructor, capability,
profile binding provenance, parent/slot path where inline, explicit-name provenance, and configuration
digest excluding Secret values. Alchemy state and migration receipts use that identity rather than
process memory addresses.

The uncommon explicit escape hatch is uniform across provider implementations and deliberately distinct
from provider-native resource names:

```ts
const database = Database.postgres({
  cluster,
  database: "control",
}).identified("control-database.v1");
```

`identified(...)` sets logical implementation identity only. It does not rename a database, Kubernetes
object, Alchemy resource, Secret, endpoint, or capability token. Ordinary statically discoverable values
do not need it; diagnostics recommend it only when refactoring, dynamic construction, or shared lifecycle
would otherwise make identity unstable.

Moving or renaming an unnamed declaration may produce an identity migration. `archimancy plan` explains the
change and suggests an explicit stable ID when preserving identity is intended. Changing only a consumer
does not rename a reused dependency. Two IDs that claim one canonical physical resource fail before
mutation even when their semantic implementation identities differ.

Renaming a profile while its binding declaration remains the same does not rename the implementation.
Moving an unnamed declaration between modules or profile fragments may change authored provenance; when no
explicit stable ID exists, the planner emits a proposed identity migration rather than silently replacing
state. Provider, configuration, physical identity, and lifecycle changes remain independently
migration-significant.

### Recursive resolution invariants

The canonical declaration registry captures dependency records and their operation/guarantee lists when an implementation is declared. Later mutation of caller-owned records cannot change dependency slots or selected references, or expand private operations during profile resolution. Token and implementation object references are retained to preserve explicit sharing. This capture alone does not grant runtime authority. The selected private constructor now derives typed provider dependencies from one declaration, and managed HTTP/workflow workloads hydrate the exact plan closure in dependency order with only declared callable operations. Owner-local generated-source tests do not establish packed downstream execution, live readiness, retained migration or the original customer journey; those remain acceptance gates. The legacy discriminator-based private constructor remains migration input.

Recursive implementation planning must:

1. preserve stable implementation identity and source provenance;
2. resolve capability references through the selected profile;
3. validate each dependency's semantic contract and required guarantees;
4. reject missing bindings, dependency cycles, and ambiguous identities with the complete dependency path;
5. materialize a reused implementation once while retaining every consumer edge;
6. preserve exactly one lifecycle authority for every physical resource;
7. create dependencies before consumers and delete consumers before dependencies;
8. keep shared, singleton, retained, and external lifecycle contracts explicit;
9. reject two implementation nodes that claim the same physical identity independently;
10. propagate readiness and migration impact through dependency edges without collapsing status authority;
11. infer application runtime access only from explicit closure capability use;
12. grant provider-internal runtime access separately and only for declared dependency operations;
13. never expose nested credentials, clients, or capabilities through the parent callback context;
14. preserve dependency identity and resumable lifecycle state in compiled artifacts and Alchemy state.

Required diagnostics include `PROVIDER_IMPLEMENTATION_IDENTITY_UNSTABLE`,
`PROVIDER_IMPLEMENTATION_IDENTITY_COLLISION`, and `PROVIDER_IMPLEMENTATION_RENAME_MIGRATION` in addition
to the dependency and physical-identity diagnostics below.

### Framework-wide building-block standard

The same composition rule applies across the maintained domain:

| Higher-level implementation | Representative typed dependencies |
| --- | --- |
| `OperatorRuntime.kubernetes(...)` | Kubernetes cluster implementation/reference |
| `OperatorRuntime.distributed(...)` | transactional database, scheduler, optional queue/lease implementations |
| `ManagedModelStore.*(...)` | database or Kubernetes cluster implementation/reference |
| durable `JobRuntime` | queue, execution host, result/progress store, scheduler |
| `WorkflowEngine` | durable store, queue, scheduler, execution host |
| `ActorRuntime` | cluster or compute implementation, durable store, object storage, scheduler/alarms |
| request/HTTP runtime | application host, identity admission, authorization, command/query/stream gateways |
| command/query/stream gateway | identity admission, authorization, cursor/envelope authority, semantic runtime/store |
| application-event/stream runtime | source outbox/log, consumer-state store, execution host |
| query-batch runtime | query source, finite Job runtime, checkpoint/result store |
| saga coordinator | Workflow engine and receipt/effect stores |
| signal/approval runtime | transactional store, outbox/event publication, authority receipt store |
| projection/index runtime | source log/query, destination store, rebuild Job runtime |
| object-storage runtime | object backend, intent/envelope authority, metadata store, optional upload gateway |
| search implementation | source/index store, ingestion Job or stream runtime, embedding/inference implementation |
| analytical projection implementation | source log/query, analytical database, checkpoint store, rebuild Job runtime |
| identity and authorization implementation | identity directory/session verifier, policy or relationship store, receipt/version authority |
| billing implementation | billing provider, transactional entitlement store, event ingress, reconciliation runtime |
| application host | artifact/registry, execution environment, networking, Secret/config projection, health contract |
| HTTP/DNS/TLS exposure | application endpoint, router/load balancer, certificate, DNS publication implementations |
| ML implementation | inference host/endpoint, model artifact store, optional batching runtime |
| `codeAgent()` / `researchAgent()` | Actor runtime, agent harness, workspace/search/browser/evidence capabilities |
| Builder | code-agent implementation, repository, workspace, process, preview, and journey implementations |

Each higher-level constructor accepts only the dependencies its semantic guarantee requires. Convenience
presets may assemble recommended defaults, but their result is an ordinary inspectable implementation
value with the same dependency graph.

### Building-block conformance rules

Every maintained provider family is audited against one shape before v0.9 freezes:

1. Semantic application behavior depends on a capability, never a provider client or infrastructure
   resource.
2. The top-level application assembly binds that capability to one inspectable implementation value.
3. A higher-level implementation accepts lower-level implementation values or capability references in
   named, typed dependency slots; it does not reach into a process-global registry or silently provision a
   hidden prerequisite.
4. Inline dependencies remain private provider machinery. A callback receives them only when application
   source explicitly consumes their capability.
5. Reusing one value or one capability reference is the only implicit sharing signal. Presets may name and
   expose their constituent implementation graph but may not erase it.
6. Runtime adaptation, deployment contribution, readiness, lifecycle, migration, evidence, and authority
   remain separable for every node in the graph.
7. Provider-internal access is least-privilege and derived from declared dependency operations. It is not
   inherited as the union of every operation the dependency could perform.
8. A graph containing the same physical resource under two lifecycle authorities fails before mutation.

The v0.9 work is therefore not complete merely because provider constructors accept nested objects. The
compiler and plan must recognize those objects as typed implementation nodes, preserve their identity and
edges, and apply the recursive invariants above. Existing flat provider records in the v0.8 implementation
are migration input, not evidence that this contract has already been attained.

### v0.8 provider-registry migration audit

The existing public registry is normalized deliberately rather than replaced with a second provider API:

| Existing family | v0.9 implementation dependency treatment |
| --- | --- |
| `IndexStore`, `ModelStore`, `CounterStore` | accept the concrete database, cache, Kubernetes cluster, or state-store implementation that owns persistence |
| `EventSource`, `EventLog`, `Queue` | expose integrated implementations or compose source/log, delivery, checkpoint, scheduler, and execution implementations explicitly |
| `Secret`, `CredentialStore` | accept typed Secret authority/backend implementations; never pass resolved values or ambient credential clients |
| `ObjectStorage` | compose backend, metadata/intents, envelope authority, and gateway only where the selected implementation requires them |
| `HttpExposure`, `Certificate`, `DnsPublication` | compose from an application endpoint and independently replaceable routing, certificate, and DNS implementations |
| `WorkflowEngine` | preserve one engine capability while making durable store, queue, scheduler, and execution-host dependencies inspectable |
| `ProjectionStore` | become one destination-store implementation consumed by projection runtimes rather than silently owning replay or worker infrastructure |
| `ContainerRegistry` | compose registry endpoint/service, credential authority, artifact publication, and lifecycle management without exposing push credentials to callbacks |
| `ApplicationHost` | accept artifact/registry, execution environment or cluster, networking, Secret/config projection, and health implementations |
| `RequestIdentity`, `Authorization` | keep authentication and policy decisions distinct while composing explicit directory/session, policy/relationship, receipt, and version authorities |
| `StructuredGeneration` | accept endpoint/host, credential, model-routing, usage, and optional batching implementations behind the semantic generation capability |
| Typed decision inference over `ML.model()` | bind a qualified probabilistic decision implementation through the existing logical ML model implementation token with exact artifact, calibration, rubric, candidate-set, trust/egress and usage configuration under `rfp-v09-typed-decision-inference.md`; no independent `DecisionInference` token or generic ML runtime duplication |
| `ProcessActorRuntime` physical facet | bind a qualified isolated actor substrate with pinned image/snapshot, routing, one worker-pool, credentials and lifecycle beneath an existing logical actor-backed capability under `rfp-v09-process-actors.md`; `ActorRuntime` retains identity, admission and receipts, and ordinary actor physical selection remains independent |

Existing compact constructors may remain as convenience presets when they return the same graph described
above. A preset must not hide a separately lifecycle-owned service, depend on an ambient singleton, or
make a private dependency callable from application code. Default implementations are ordinary named
implementation values selected by explicit assembly policy; they are not special compiler branches.

## Normative AWS and Kubernetes golden profiles

v0.9 must deliver Chirp with unchanged semantic source while two complete production profiles satisfy the
same bounded capability set. Chirp owns this gate because it is already the distributed-systems and
provider-composition pressure test; GuestBook remains the readability floor and Agentic Start remains the
production-shaped product convention. This is not broad multi-cloud parity. It is a deliberately narrow
proof that the profile and recursive implementation model works as a product rather than as disconnected
provider demonstrations.

The minimum shared capability set is:

- primary transactional database and managed-model store;
- `OperatorRuntime`;
- finite `JobRuntime`;
- `ApplicationHost` with immutable artifact, readiness, and graceful shutdown;
- object storage;
- durable application event log;
- analytical database and lakehouse query/dataset capabilities used by Chirp's maintained product
  experience;
- container registry;
- HTTP exposure, certificate, and DNS publication.

The shared set is derived from Chirp's unchanged semantic source and user-visible product behavior, not
from whichever constructors are easiest to lower. A profile may not leave an authored analytics handle
bound to an older ambient/default provider while claiming complete AWS or Kubernetes production parity.

For the maintained profiles:

- local analytics requires real DuckDB publication/query evidence;
- Kubernetes analytics requires a maintained provider such as ClickHouse with live readiness, query,
  update, recovery, schema-evolution, cancellation, pagination, and teardown evidence; and
- AWS analytics requires real Athena/Glue/S3 IAM, encryption, catalog-propagation, query, cancellation,
  retention, cost-boundary, drift, and cleanup evidence.

AWS cleanup authority is resource-scoped and fail-closed. A dataset publisher may always remove its own
exact staging lease objects, but unretained snapshot objects and Glue tables remain intact unless the
application explicitly opts into `forceDeleteUnretainedData`. Qualification fixtures use that same public
flag with a unique per-run dataset prefix and catalog identity; there is no ambient test-mode bypass. The
opt-in grants `s3:DeleteObject` only beneath the dataset's canonical prefix and `glue:DeleteTable` only for
its exact catalog database/table scope. Runtime cleanup additionally requires the deterministic snapshot
table identity and matching Archimancy dataset ownership metadata. Tests must prove neighboring S3 keys and
foreign Glue tables survive. Query workloads remain read-only against dataset objects and Glue metadata
regardless of the publisher's cleanup policy.

Chirp's maintained production profiles commit v0.9 to these analytical/lakehouse capabilities. They may not
be removed from the product behavior, plan, tutorial, or maturity claim to make the release pass. A
deterministic or simulated provider cannot qualify a real AWS or Kubernetes claim; failure of either live
production profile blocks v0.9.

### Frozen provider-constructor vocabulary

Provider implementations are discovered beneath the semantic capability they satisfy:

```text
Database.auroraPostgres(...)       Database.postgres(...)
OperatorRuntime.distributed(...)   OperatorRuntime.kubernetes(...)
JobRuntime.aws(...)                JobRuntime.kubernetes(...)
FiniteExecutionHost.aws(...)       FiniteExecutionHost.kubernetes(...)
Scheduler.eventBridge(...)         Scheduler.postgres(...)
Queue.sqs(...)                     Queue.jetStream(...)
JobResultStore.postgres(...)       shared portable implementation
ApplicationHost.aws(...)           ApplicationHost.kubernetes(...)
ObjectStorage.s3(...)              ObjectStorage.rookCeph(...)
EventLog.kinesis(...)              EventLog.jetStream(...)
Lakehouse.athenaQueries(...)       AnalyticalDatabase.clickhouse(...)
ContainerRegistry.ecr(...)         ContainerRegistry.harbor(...)
HttpExposure.aws(...)              HttpExposure.kubernetes(...)
Certificate.acm(...)               Certificate.certManager(...)
DnsPublication.route53(...)        DnsPublication.externalDns(...)
```

Provider namespaces such as `AWS` and `Kubernetes` construct reusable account/cluster configuration and
lower-level infrastructure implementations. They do not own parallel aliases such as
`AWS.managedJobs(...)` or `AWS.s3(...)` for the semantic provider constructors above.

### AWS profile

```ts title="src/profiles/production-aws.ts"
application.profile("production-aws", profile => {
  const account = AWS.account({
    accountId: config.env("AWS_ACCOUNT_ID"),
    region: config.env("AWS_REGION"),
    credentials: secret.env("AWS_CREDENTIALS"),
  });

  const database = Database.auroraPostgres({
    account,
    database: "application",
    retention: "retain",
  });
  const scheduler = Scheduler.eventBridge({ account });
  const queue = Queue.sqs({ account });
  const jobResults = JobResultStore.postgres({ database });
  const registry = ContainerRegistry.ecr({ account });
  const eventLog = EventLog.kinesis({ account });
  const researchSearch = WebSearch.searxng({
    endpoint: config.env.url("SEARXNG_ENDPOINT"),
    credentials: secret.env.optional("SEARXNG_CREDENTIALS"),
  });
  const researchRetriever = SourceRetriever.http({
    network: NetworkPolicy.publicWeb({ denyPrivateRanges: true }),
  });
  const jobHost = FiniteExecutionHost.aws({ account, registry });
  const host = ApplicationHost.aws({ account, registry });
  const certificate = Certificate.acm({
    account,
    domain: config.env("APPLICATION_DOMAIN"),
  });
  const dns = DnsPublication.route53({
    account,
    zone: config.env("ROUTE53_ZONE"),
    hostname: config.env("APPLICATION_DOMAIN"),
  });

  profile.provide(PrimaryDatabase, database);
  profile.provide(Workspace.store, ManagedModelStore.postgres({ database }));
  profile.provide(
    OperatorRuntime,
    OperatorRuntime.distributed({ database, scheduler, queue }),
  );
  profile.provide(
    JobRuntime,
    JobRuntime.aws({
      account,
      queue,
      executionHost: jobHost,
      results: jobResults,
      scheduler,
      events: eventLog,
    }),
  );
  profile.provide(ApplicationHost, host);
  profile.provide(
    Attachments,
    ObjectStorage.s3({
      account,
      bucket: "application-attachments",
      retention: "retain",
    }),
  );
  profile.provide(EventLog, eventLog);
  profile.provide(ResearchSearch, researchSearch);
  profile.provide(ResearchRetriever, researchRetriever);
  profile.provide(ContainerRegistry, registry);
  profile.provide(Certificate, certificate);
  profile.provide(DnsPublication, dns);
  profile.provide(
    HttpExposure,
    HttpExposure.aws({ account, host, certificate, dns }),
  );
});
```

The AWS implementations use native or focused Alchemy resources. `FiniteExecutionHost.aws(...)` may
choose among maintained Lambda, ECS/Fargate, or Batch execution hosts only when the semantic execution
envelope permits the choice and the plan explains it. `JobRuntime.aws(...)` coordinates through the
explicit host, queue, result, scheduler, and event implementations. The profile does not emit
CloudFormation.

### Shared EKS product identity

The shared EKS product profile selects Ory with
`identity: { identitySchema }` in its product definition. Publish dedicated
installation databases in the platform outputs before applying the product.
The tenant database setup uses separate logins for the installed services.
The product plan retains the Ory keys under its own Secrets Manager prefix
and waits for the External Secrets projections before TypeKro starts Ory.

The product hostname is the HTTPS issuer. The internal Gateway serves
Kratos browser flows under `/__archimancy/ory/kratos` and Hydra's OAuth and OIDC
endpoints. Peer application workloads use namespace-local Service endpoints
for administration. Agentic Start selects these references in its
`aws-platform` profile and leaves the Ory lifecycle in the product plan.

The shared product composition uses TypeKro component selection to install
Kratos and Hydra. Its database projection covers those two services. Existing
installation databases remain under the platform's retained storage lifecycle.

An EKS product can declare a generated secret as
`{ id: 'cursor', keys: ['key'], generate: { characters: 48 } }`.
Secrets Manager generates that field once under `/<product>/<environment>/cursor`.
The platform's retained key encrypts it, and External Secrets projects it into
the workload's namespace after the retained secret is ready.

### Kubernetes profile

```ts title="src/profiles/production-kubernetes.ts"
application.profile("production-kubernetes", profile => {
  const cluster = KubernetesCluster.current();
  const database = Database.postgres({
    cluster,
    database: "application",
    storage: { size: "100Gi" },
    retention: "retain",
  });
  const eventLog = EventLog.jetStream({
    cluster,
    replicas: 3,
    storage: { size: "50Gi" },
  });
  const researchSearch = WebSearch.searxng({
    cluster,
    name: "research",
  });
  const researchRetriever = SourceRetriever.http({
    cluster,
    network: NetworkPolicy.publicWeb({ denyPrivateRanges: true }),
  });
  const jobQueue = Queue.jetStream({ eventLog });
  const scheduler = Scheduler.postgres({ database });
  const jobResults = JobResultStore.postgres({ database });
  // Supplied by the deployment's typed TypeKro Harbor integration.
  const registry = ContainerRegistry.harbor({
    installation: harborInstallation,
    project: "application",
    management: { secretNamespace: "application" },
  });
  const jobHost = FiniteExecutionHost.kubernetes({ cluster, registry });
  const host = ApplicationHost.kubernetes({ cluster, registry });
  const certificate = Certificate.certManager({
    cluster,
    issuerRef: { name: "letsencrypt", kind: "ClusterIssuer" },
  });
  const dns = DnsPublication.externalDns({
    cluster,
    hostname: config.env("APPLICATION_DOMAIN"),
  });

  profile.provide(PrimaryDatabase, database);
  profile.provide(Workspace.store, ManagedModelStore.postgres({ database }));
  profile.provide(OperatorRuntime, OperatorRuntime.kubernetes({ cluster }));
  profile.provide(
    JobRuntime,
    JobRuntime.kubernetes({
      cluster,
      queue: jobQueue,
      executionHost: jobHost,
      results: jobResults,
      scheduler,
      events: eventLog,
    }),
  );
  profile.provide(ApplicationHost, host);
  profile.provide(
    Attachments,
    ObjectStorage.rookCeph({
      cluster,
      storageClassName: "ceph-bucket",
      retention: "retain",
    }),
  );
  profile.provide(EventLog, eventLog);
  profile.provide(ResearchSearch, researchSearch);
  profile.provide(ResearchRetriever, researchRetriever);
  profile.provide(ContainerRegistry, registry);
  profile.provide(Certificate, certificate);
  profile.provide(DnsPublication, dns);
  profile.provide(
    HttpExposure,
    HttpExposure.kubernetes({ cluster, host, certificate, dns }),
  );
});
```

Every Namespace, CRD, operator, Helm release, workload, Service, policy, certificate, and DNS-related
Kubernetes object is composed with TypeKro and deployed through TypeKro's Alchemy integration. The
profile does not construct raw Kubernetes resources or invoke a second deployment engine.

`WebSearch.searxng({ cluster, ... })` creates its deterministic Namespace through TypeKro when no
namespace is supplied. Supplying `namespace` means the Namespace is an injected, externally owned
dependency and the provider does not create or delete it; no separate namespace-ownership flag exists.
`WebSearch.searxng({ endpoint, credentials })` binds an externally managed deployment and contributes no
infrastructure. Both forms satisfy the same `ResearchSearch` capability and provider conformance suite.

### Golden-profile evidence

The same Chirp semantic source and journeys must pass both profiles. The maintained research acceptance
application likewise keeps its semantic source unchanged while the profiles select managed Kubernetes or
external SearXNG. Qualification requires:

1. deterministic `plan`, apply, update, drift repair, reconciliation, and dependent-first teardown;
2. actual live readiness for every capability in the minimum set;
3. one shared implementation node when a database, queue, registry, event log, or cluster value is reused;
4. no transitive callback authority from private scheduler, queue, cluster, registry, or credential
   dependencies;
5. identical managed-model reconcile behavior and finite-Job lifecycle semantics;
6. immutable artifact and endpoint evidence, including certificate and DNS readiness;
7. retained-data behavior and explicit destructive-deletion authority;
8. the same research-agent journey through managed Kubernetes SearXNG and externally bound SearXNG,
   including safe retrieval, evidence persistence, restart recovery, provider replacement, and teardown;
9. exact TypeKro/Alchemy implementation-boundary validation;
10. source-attributed plan differences that explain physical resources, lifecycle, guarantees, maturity,
   cost-relevant configuration, and rejected alternatives; and
11. clean packed-consumer and package-isolation tests proving one profile does not eagerly import the
    other's provider SDKs or deployment packages.

## Deployment identity

Deployment still requires a stable operational identity for Alchemy state, updates, migration, and
teardown. That identity belongs to CLI/project configuration:

```bash
archimancy deploy --profile production
archimancy deploy --profile production --name production-us
```

For the common case, the deployment name defaults deterministically from project and profile. Multiple
deployments may use the same profile with different externally resolved configuration values and names.

The deployment record contains profile digest, application digest, config/Secret provenance digests,
provider resolutions, physical identities, migration state, and receipts. It is not authored as an
application graph node and cannot override provider bindings.

`--environment` may remain a configuration-source convenience only if it cannot select providers or
deployment machinery independently of the profile. `--profile`, `--name`, and configuration-source flags
have non-overlapping authority.

## Resolution algorithm

Resolution is deterministic:

1. Load the canonical semantic application graph.
2. Select the profile, or the implicit default assembly when no profiles exist.
3. Compose profile fragments and reject duplicate/conflicting binding authorities.
4. Resolve every semantic capability through typed provider bindings and qualifications.
5. Recursively resolve implementation-value and capability-reference dependencies, preserving sharing and
   rejecting cycles or ambiguous identity.
6. Validate each provider's typed configuration, Secret provenance, dependency contracts, and guarantees.
7. Ask each provider for its semantic guarantees, runtime adapter, optional deployment contributor,
   lifecycle, maturity, evidence, and physical requirements.
8. Allow a provider to choose among its qualified internal hosts only when the execution envelope permits
   every candidate and the choice is deterministic.
9. Build the actual physical resource/dependency graph.
10. Validate cross-provider network, identity, Secret, data, lifecycle, and migration requirements.
11. Emit one deterministic `ApplicationPlan` with source provenance and rejected alternatives.

No stage may mutate the semantic application graph to make a provider implementation convenient.

## ApplicationPlan contract

The alpha.1 `ApplicationPlan.resolution` now carries the canonical recursive
`ApplicationImplementationPlan` alongside legacy capability-resolution facts.
Each capability resolution links to its canonical implementation identity;
the identity registry, validator, serializer, diff, text explanation, and graph
renderer all include implementation nodes and their private/reused dependency
edges. The compiler accepts this plan as an explicit discovered input and
preserves it into the emitted `application-plan.json`. Automatic discovery
from the new profile authoring surface remains the next implementation step;
the compiler does not infer a v0.9 implementation graph from installed
packages or silently reinterpret legacy target selection.

The plan records provider resolution and actual physical outputs rather than a global target, placement,
or substrate authority:

```ts
interface ApplicationProviderResolutionPlan {
  semanticRequirement: ApplicationGraphNodeReference;
  provider: ProviderImplementationReference;
  dependencies: readonly ProviderImplementationDependencyPlan[];
  configuration: ProviderConfigurationProvenance;
  runtimeAdapter: RuntimeAdapterReference;
  deployment?: {
    contributor: DeploymentContributorReference;
    resources: readonly PhysicalResourceReference[];
  };
  external?: ExternalBindingReference;
  executionHost?: PhysicalExecutionHostReference;
  lifecycle: LifecycleClassification;
  guarantees: readonly SemanticGuaranteeReference[];
  maturity: ProviderMaturity;
  evidence: readonly ConformanceReceiptReference[];
  decision: ProviderDecisionProvenance;
}
```

Physical references name what actually exists, for example an Alchemy `AWS.Lambda.Function`, an
`AWS.ECS.TaskDefinition`, a TypeKro composition, a Kubernetes resource emitted by that composition, or an
external endpoint binding. Derived summaries may group evidence by AWS, Kubernetes, local, or external
provider families, but those summaries do not become selection authority.

Portable plan admission also rejects an external implementation attributed to a managed physical node,
even when its contributor matches or its observation fact is external. Observation evidence cannot
grant lifecycle authority; imported plans undergo the same validation as compiler output.

The TypeKro/Alchemy deployment boundary is validated from the actual contributor and resources. Provider
authors do not copy a public substrate field that can disagree with implementation.

## `explain` and diagnostics

`archimancy explain` answers:

- Which profile was selected?
- Which source selected each provider implementation?
- Which typed configuration and Secret bindings does it require?
- Which implementation dependencies were inlined, shared, or resolved through capability references?
- Which dependencies are private provider machinery versus explicitly application-visible capabilities?
- What runtime adapter will callbacks receive?
- What physical resources and execution hosts will exist?
- Why did an AWS job provider select Lambda, Fargate, or Batch?
- Which guarantee rejected another implementation?
- What crosses provider or network boundaries?
- Which resources are managed, shared, external, or retained?
- What changes if another profile is selected?

Required diagnostics include:

- `PROFILE_NOT_SELECTED`
- `PROFILE_BINDING_CONFLICT`
- `PROFILE_FRAGMENT_CYCLE`
- `PROFILE_PROVIDER_INCOMPATIBLE`
- `PROVIDER_DEPENDENCY_MISSING`
- `PROVIDER_DEPENDENCY_INCOMPATIBLE`
- `PROVIDER_DEPENDENCY_CYCLE`
- `PROVIDER_IMPLEMENTATION_IDENTITY_AMBIGUOUS`
- `PROVIDER_IMPLEMENTATION_IDENTITY_UNSTABLE`
- `PROVIDER_IMPLEMENTATION_IDENTITY_COLLISION`
- `PROVIDER_IMPLEMENTATION_RENAME_MIGRATION`
- `PROVIDER_PHYSICAL_IDENTITY_CONFLICT`
- `PROVIDER_CONFIGURATION_INVALID`
- `PROVIDER_SECRET_BINDING_INVALID`
- `PROVIDER_HOST_UNSATISFIABLE`
- `PROVIDER_GUARANTEE_WEAKENED`
- `PROVIDER_NETWORK_UNAVAILABLE`
- `PROVIDER_EVIDENCE_INSUFFICIENT`
- `DEPLOYMENT_IMPLEMENTATION_BOUNDARY_VIOLATION`
- `DEPLOYMENT_NAME_CONFLICT`
- `LEGACY_TARGET_SELECTOR_FORBIDDEN`
- `PROFILE_MIGRATION_REQUIRED`

Every failure names the semantic requirement, selected profile, binding source, provider configuration,
rejected implementation or host, missing guarantee, and concrete remediation.

## Lifecycle and migration

Changing a profile name does not itself define migration. The planner compares provider identity, physical
resource identity, account/region/cluster/endpoint identity, lifecycle authority, state authority, and
compatibility evidence.

Migration classes include:

- implementation-only compatible update;
- provider replacement;
- execution-host replacement;
- stateful data migration;
- ownership transition between managed/shared/external;
- deployment rename or split;
- unsupported cross-provider migration requiring explicit export/import or retention.

Running the same source against different providers does not imply live migration between them.

Kubernetes cluster-scoped infrastructure effects require a nominal capability
issued by the concrete provider in the operation host. The capability binds the
graph connection digest to the authenticated API server, CA/auth fingerprint and
the provider-native cluster UID. It lists typed consequential siblings, returns
redacted UID/resourceVersion observations in short-lived single-use receipts, and
re-reads them immediately before each plan, apply, destroy or cleanup effect.
Callers cannot supply structural discovery or verification implementations. An
identity-changing reuse additionally requires a provider-owned, binding-scoped
migration ConfigMap containing exact source, target and state identities; a claim
or caller-authored record alone grants no authority.

Persisted v0.8 plans containing a global target remain readable through a versioned compatibility decoder.
The decoder reconstructs provider and physical-resource facts only when the recorded plan makes them
unambiguous. It never writes new target-shaped authority. Reading is not active-state adoption. The
[ApplicationPlan and Deployment-State Migration RFP](./rfp-v09-application-plan-and-deployment-state-migration.md)
owns source-baseline qualification, physical identity mapping, Alchemy/TypeKro state adoption,
lifecycle-authority transfer, interruption recovery, rollback, GitOps procedures, and deletion during
migration. Ambiguous state fails before mutation with migration guidance.

### Postgres recovery on the AWS platform

The platform's Alchemy deployment holds its lease while it waits for the final
CNPG backup, switches WAL on the primary and verifies the archive before
destroying the disposable tier. Drain writers before invoking teardown. The
operator needs exec access to the Postgres pod and read access to the archive.

`archimancy postgres-backups --profile <profile>` reads the retained archive with
the selected profile. Its JSON output includes the generations in use and
the newest base backup with completed metadata and continuous WAL.
`--generation <number>` limits the search. Set `restoreFromGeneration` and
`restoreFromBackupId` to that pair and choose an unused archive generation.
Apply rechecks the exact backup before bootstrap. A profile can withdraw
individual bases with `excludedBackups`, each with a generation and backup ID.

## Documentation vocabulary

Ordinary documentation teaches:

```text
capability   what application behavior needs
provider     how that capability is implemented
profile      which provider bundle is selected
configuration typed inputs supplied to those providers
plan         what runtime and infrastructure those bindings produce
```

Documentation may say “AWS provider,” “Kubernetes implementation,” or “external database” when describing
real implementations and evidence. It does not teach target, placement, substrate, or installation as
additional application assembly concepts.

A named Kubernetes cluster may be a provider configuration value or an explicitly injected capability. It
does not imply where the rest of the application runs. Likewise, using S3 does not classify the whole
application as an AWS target.

## Package boundary

Core profile contracts belong with application assembly. Provider configuration types belong to their
provider packages. Physical planning belongs to deployment/provider packages. Kubernetes and AWS
dependencies stay outside semantic profile types and load only when their implementations are selected.

No profile package may eagerly import all providers. Optional presets return typed profile fragments or
profile constructors and preserve package pruning.

## Implementation sequence

### Current implementation status

The target-free profile registrar, deterministic recursive resolver, digest-bound plan-set artifact, and
deployment-time profile selection are implemented. Maintained database, search, object-storage,
workflow, scheduling, actor, and analytics constructors now carry inspectable implementation metadata
automatically, including reusable private dependency edges. Application authors use the constructors
directly; `defineApplicationCapabilityImplementation(...)` remains a provider-author seam.

Selected PostgreSQL graph lowering replaces an authored model/query/stream
connection with the chosen managed Secret or local provider reference and sets
the model's physical database name from that same chosen implementation.
`application.inject(qualifiedToken)` now resolves target-free assembly-profile
provisions without a duplicate unconditional binding, and
`application.database.bind(...)` retains that selection while promoting the
original Drizzle table. The selected model's backing resources, runtime
connection, and database name follow the same plan.
Portable query selections follow that same promoted source: physical database,
source authority and canonical selection digest are rebound together after
verifying authored source and provider correspondence. Query-batch Jobs retain
the resulting exact digest. An unrelated source or mismatched digest is refused;
selection does not repair forged authority or mutate the authored graph.
A managed selected PostgreSQL provider contributes its CNPG Cluster to the TypeKro resource graph;
an external selected provider does not. Server-private worker projection reads
only the selected branch from the compiler's trusted discovery grant, not from
serialized selected-graph provenance. These source and compiler regressions do
not qualify local PostgreSQL effect execution, retained-state migration, or
the original product journey.
An instance spec supplied for deployment value materialization does not change
the assembly profile's authority: the compiler carries the exact selected
implementation grant through installation materialization, including when no
legacy discriminator branches remain. Its private provider, WorkflowEngine and
scheduler projections continue to use the authored assembly selection.
An injected qualified capability may be bound in only some declared profiles.
The selected plan rejects an unbound profile with
`CONNECTION_PROVIDER_BINDING_MISSING` before physical lowering; an authoring
fallback cannot become a deployment or runtime provider for that profile.
The public `profile.provide(token, implementation)` signature now infers the
capability contract from `token` and checks the implementation against it. A
Scheduler implementation cannot be supplied for a TransactionalDatabase token
through the profile callback merely because both values carry valid provider
metadata. This authoring type correction does not resolve the selected binding
on its own; the selected-binding source repair above supplies that join.
For a token whose historical contract also includes a primitive selector,
`provide(...)` derives the implementation type from the contract's object arm.
This preserves the token-inferred check for `IndexStore` and its qualified
tokens without allowing a mismatched object implementation.

The first configuration contract is also implemented: `config.env(...)`, typed URL/integer/boolean
variants, and `secret.env(...)` produce immutable source references with deterministic, Secret-safe
provenance. They never read `process.env` while authoring the application and never place resolved Secret
values in implementation plans or configuration digests.

An internal pure contribution pass now traverses an already resolved implementation DAG, including
private dependencies and shared implementations exactly once. It preflights all contributor IDs and
provider constructor versions before invoking planning callbacks, snapshots inputs/results, preserves
private dependency operations, and checks explicit physical resource claims across logical declarations.
It also rejects contribution edges without declared endpoints and output inputs without an exact
producer output and `requiresOutput` edge, including sensitivity and persistence mismatches.
Managed contribution nodes require provider-owned connection/type/native-identity claims. The pass does
not select a profile again, infer a target, grant runtime access or execute infrastructure effects.
Canonical CLI and lifecycle dispatch still need to consume its output.
An internal execution-requirements artifact now derives managed apply coverage and every implementation readiness gate from the same resolved plan and physical contribution pass. External and runtime-only providers still require readiness evidence. Dependency readiness prerequisites and private operation edges are retained; all inputs/results are snapshotted before provider planning callbacks can affect completeness. The artifact digest binds the complete required work, but does not supply provider methods, network authority, readiness observations or commit evidence. Requirement IDs are stable slots; fulfillment must match both the original transition and exact artifact digest, never an ID alone. Canonical coordinator consumption and coalesced backend lifecycle qualification remain open.

The Kubernetes deployment compiler now accepts a selected provider with no deployment contributor only when its exact profile binding joins an implementation-plan declaration that also omits one. It retains a runtime-only provider fragment and contributes no owned infrastructure. A missing or changed binding, profile digest, configuration digest, or a declared contributor absent from the registry still fails. This permits external/runtime-only application providers to reach later physical checks without adding their identities to Archimancy' built-in catalog. It does not satisfy the provider's readiness, execution-scoped evidence, egress, retained state, or runtime journey.

The owned Celld operator TypeKro composition now uses one portable CRD readiness
strategy that checks the full served CelldFleet OpenAPI schema, schema revision
and Kubernetes Established/NamesAccepted conditions. The opt-in live upgrade
test reuses this source check. It does not authorize adoption of a retained
foreign CRD, supply an external-operator binding or prove fleet recovery.

Internal CLI method preparation now consumes the same contribution/requirements pass and supplied reviewed factories. It preflights complete apply/readiness coverage and exact provider versions before factory callbacks, validates methods through the shared effect protocol, and captures canonical input before schema callbacks. It neither dispatches effects nor grants authority. Retained method admission, dependency fulfillment, commit evidence and canonical command wiring remain open.

An initial canonical transition admission record now retains the exact application artifact, implementation plan, physical plan and complete execution-requirements digests with a framework-generated transition ID. Older internal admissions without the execution-requirements binding fail closed and remain untouched; they require qualified recovery/migration rather than implicit enrichment. The same request recovers that ID after lease reopening or lost acknowledgement; changed requests fail closed. Deployment-scoped authorization is checked before persistence and disclosure. An atomic empty-deployment condition rejects prior records and tombstones even if they arrive after inspection. This is initial apply admission only: the coordinator commit/migration frontier, subsequent transitions and canonical CLI remain open. Existing transition records must not be deleted to bypass unresolved work.

An internal deployment-operation admission primitive persists a transition/implementation/operation slot under the operational lease, retaining the original effect identity across reopening. Changed plan digests, provider revisions and causal principals fail closed. It reuses the existing receipt chain; it does not create or authorize transitions. The canonical coordinator must recover an admitted transition instead of inventing another one, and CLI wiring remains open.

An internal retained evidence inspector now joins the exact operation admission to its validated receipt chain, with current authorization and lease checks before reading and disclosing results. It performs no provider probe or mutation. Missing or unknown evidence remains incomplete; overall requirement coverage, observation freshness and coordinator commit still need qualification.

Read-only operation recovery now shares the exact retained binding validator without creating missing state. Coordinator evidence checks must use retained identities; a missing operation is incomplete, and an unknown receipt remains unknown. This does not implement fulfillment verification or commit authority.

The operational method bridge can consume that admission directly under its execution lease. A current authorization callback checks the exact transition, physical plan, selected method and input digest before admission and again before dispatch. Input digests are part of the retained binding, so changed method input cannot reuse an existing operation. Invalid inputs and denied requests create no operation admission record. Older internal records without the input binding fail closed. The explicit-identity path remains only for internal callers that already own admission; neither path creates canonical transitions or grants migration authority.

An internal operational method bridge now supplies lease-scoped Alchemy state and explicit runtime
configuration through the existing effect receipt runner. Current authority and lease epoch are checked
around dispatch, including after awaited authorization; terminal result disclosure is reauthorized.
A native PostgreSQL apply method now binds one validated contribution digest, uses shared authoring
schemas and declares its current unfenced/non-retryable boundary explicitly. Its result means Alchemy
transaction application, not SQL readiness. Actual method observation/recovery and exact transition-owned
logical identity remain qualification work. Concrete methods, plan admission and retained migration
still need to be wired into the CLI.

The native PostgreSQL Alchemy implementation now emits explicit physical contribution nodes for its
retained volume and container, including the volume output dependency and connection/configuration
digests. Its native executor accepts the contribution directly and reconstructs the exact supported resource
contract before effects; altered policies, claims, edges and connection scope are rejected. Its
declaration IDs come from that contribution. This does not yet wire recursive
contributor dispatch, runtime admission, canonical CLI execution or retained-state migration.

Increment 3 remains in progress until every maintained constructor accepts its provider-native binding
types and the deployment compiler resolves those bindings into explicit runtime projections. Increment 4
physical resource planning and Increment 5 active-state migration remain open. The exact v0.7.1 baseline
is recorded, but active-state writes remain prohibited until the executable handoff fixture passes; that
does not block these additive semantic contracts.

### Increment 1 — Contract and vocabulary

- Freeze profile, provider-configuration, provider-resolution, deployment-name, and physical-plan schemas.
- Remove target, placement, substrate, and installation from new public assembly contracts.
- Add the read-only compatibility decoder and mapping proposal for persisted target-shaped plans; do not
  adopt active state in this increment.
- Reserve stable diagnostics.

### Increment 2 — Deterministic profile resolution

- Implement profile-scoped provider bindings and fragment composition.
- Add conflict, cycle, provenance, and deterministic digest checks.
- Implement deterministic authored implementation identity, artifact serialization, rename diagnostics,
  and Alchemy-state lookup before provider materialization.
- Resolve implementation dependencies recursively, preserving sharing, consumer edges, privacy, and one
  lifecycle authority per physical identity.
- Ensure installed packages never select providers implicitly.

Native model commands expose a remaining historical default: their event
publisher can otherwise materialize the framework NATS EventLog outside the
selected implementation plan. Profile graph selection now requires an
explicit EventLog profile binding or unconditional application binding for
that command transport and fails before Alchemy effects when absent. This
source check does not qualify real broker readiness, retained adoption, or
the remaining provider-default audit.

### Increment 3 — Concrete provider configuration

- Add typed provider-native configuration values with config/Secret provenance.
- Normalize the v0.8 provider registry through the migration audit above; retain compact constructors only
  as inspectable presets over the same implementation graph.
- Prove reusable configuration does not leak credentials into callbacks, graph, plan, status, or state.
- Validate provider requirements and cross-provider physical dependencies before mutation.

### Increment 4 — Physical planning and explanation

- Emit actual runtime adapters, contributors, resources, external bindings, and execution hosts.
- Add provider-internal host-decision evidence.
- Integrate physical resource provenance into `plan` and `explain`.

### Increment 5 — CLI, migration, and qualification

- Make `--profile` and optional operational `--name` canonical.
- Remove `--target` before 1.0 and prevent `--environment` from selecting providers.
- Execute the versioned active-state migration protocol, including lifecycle-authority transfer,
  interruption recovery, rollback, forward recovery, and GitOps procedures.
- Qualify local, Kubernetes, AWS, external, and mixed-provider profiles through maintained journeys.
- Qualify the normative `production-aws` and `production-kubernetes` profiles against the same maintained
  application and minimum capability set.
- Prove deterministic plan/apply/update/migrate/delete and package isolation.

## Acceptance

- A developer selects at most one profile and never separately chooses a target, placement, or substrate.
- A simple application with unconditional providers requires no explicit profile.
- Provider constructors accept typed credentials, config, endpoint, account, region, and cluster bindings
  directly.
- Shared provider configuration is reusable without creating ambient credentials or a generic environment
  abstraction.
- Higher-level implementations accept nested implementation values or capability references and preserve
  one recursively inspectable dependency graph.
- Reusing one implementation value or capability binding materializes one implementation node; separate
  factory calls remain separate even when their configuration is equal.
- Nested dependencies remain private unless explicitly provided and do not grant transitive callback
  authority.
- Dependency cycles, capability/guarantee mismatches, and duplicate physical ownership fail before
  mutation with their complete dependency paths.
- Callback closures receive semantic capabilities, never provider credentials by default.
- One profile can bind HTTP/jobs to AWS providers, actors to a Kubernetes Celld provider, and analytics to
  external ClickHouse without classifying the whole application.
- The plan reports actual runtime adapters, resources, external bindings, hosts, lifecycle, guarantees,
  maturity, and evidence.
- No authoritative global target, placement, substrate, or application installation appears in the new
  stable graph or plan.
- An AWS managed-job provider deterministically explains Lambda versus Fargate/Batch selection from the job
  execution envelope.
- Cross-provider network, identity, Secret, lifecycle, and data requirements fail before mutation when
  unsatisfied.
- Kubernetes resources use TypeKro through Alchemy, non-Kubernetes managed resources use native/focused
  Alchemy, and external providers contribute no resources.
- `--profile production --target aws` fails with `LEGACY_TARGET_SELECTOR_FORBIDDEN` rather than applying
  precedence.
- Profile, provider-configuration, and deployment-state digests are deterministic and Secret-safe.
- Existing target-shaped persisted artifacts either migrate deterministically or fail with actionable
  guidance.
- GuestBook, Chirp, and Agentic Start use profiles and direct provider bindings as their only assembly
  model.
- Chirp passes the complete AWS and Kubernetes profile evidence contract,
  including database, reconciliation, Jobs, hosting, object storage, event log, registry, and public HTTP.

## Non-goals

- a general target/plugin marketplace;
- public placement or substrate abstractions;
- `application.installation(...)`;
- a generic cloud environment wrapper;
- string-matched provider selection;
- universal cross-provider live migration;
- identical cost, latency, availability, or scaling across implementations;
- hiding explicit provider-specific portability constraints;
- selecting providers from installed packages;
- adding provider vocabulary to domain callbacks;
- replacing TypeKro or Alchemy.

## Final decision

Profiles optionally group typed provider bindings. Provider implementations accept their own typed
configuration and Secret bindings directly. Provider resolution produces the actual runtime and physical
plan. Target, placement, substrate, and application-authored installation are not independent public
abstractions.

## Native local PostgreSQL authoring progress

`ApplicationHost.managed(...)` retains its existing constructor and implementation
identity. Its compiler-owned physical contribution is now declared explicitly, so
the canonical plan can attribute the emitted application composition and immutable
host artifact without changing the selected profile or inventing a Kubernetes-only
host binding. A fresh Kubernetes plan also treats an unserved custom-resource API
as having no incumbent instances; other discovery errors still fail closed.
Neither result authorizes adoption of retained infrastructure without the
deployment-state migration receipts.

`ContainerRegistry.local()` and `ContainerRegistry.oci(...)` now preserve
their compact typed constructor signatures while returning inspectable
implementations for `profile.provide(ContainerRegistry, ...)`. Their selected
provider constructor, configuration and external lifecycle enter the canonical
implementation plan. This makes an authored registry binding possible without
reintroducing target or installation selection. Kubernetes registry resolution
now fails before deployment effects when the generated graph has no selected
`ContainerRegistry` binding, rather than inventing an OrbStack provider.
Publish/pull reachability on non-OrbStack clusters and retained registry
identity migration remain separate open qualification work.
`ContainerRegistry.orbstack()` remains available for existing authored profiles;
the local constructor retains the same image-store binding and records its own
constructor provenance. The CLI checks the selected Kubernetes nodes before
using that image store. A non-OrbStack or mixed-node cluster fails registry resolution
before publication or effects and must select a concrete reachable OCI or
Harbor provider. This check establishes context compatibility only; publish,
pull, credential and retained migration evidence remain separate requirements.
The Kubernetes and future AWS-hosted Kubernetes profile binds
`ContainerRegistry.harbor(...)` with a reachable endpoint, scoped push and pull
credentials, immutable image publication, and node pull evidence. A local image
store does not imply reachability from those clusters.

#### Explicit Harbor installation binding (source and physical qualification open)

The Kubernetes examples above express the accepted authoring contract:
`const harborInstallation = HarborInstallation.typekro(spec)` or
`HarborInstallation.external({ endpoint, adminCredentials })`, followed by
`profile.provide(HarborInstallation, harborInstallation)` and
`profile.provide(ContainerRegistry, ContainerRegistry.harbor({ installation: harborInstallation, project: "application", management: { secretNamespace: "application" } }))`.
The deployment author injects one reusable installation capability as either a
typed TypeKro Harbor installation spec or a typed external Harbor connection
with an endpoint and administrator Secret reference. It is a distinct plan-visible dependency,
not a cluster-derived default. The TypeKro-owned form must receive its
required storage, exposure, administrator and component Secret dependencies
through typed bindings. Its production profile additionally requires
external PostgreSQL and Valkey bindings. The external form declares no owned
installation resources and must never acquire their deletion authority. The
selected plan must connect
the registry project, purpose-scoped push/pull robot Secrets, publisher and
node-pull workloads to that same installation identity. A profile using
`ContainerRegistry.local()` has no Harbor installation requirement.
When a local Kubernetes node reaches that same installation through a
different host alias than the deployer, the Harbor binding may state an
optional `pullHost`. Resolution retains the installation endpoint's scheme
and port, uses the alias only for the rendered immutable image reference and
pull Secret, and keeps publication and project management on the installation
endpoint. This is an explicit transport projection of one selected registry,
not a second installation or ambient cluster choice. Production TLS and
reachable endpoint requirements remain unchanged.

The existing NodePort `publishHost` and endpoint/installation `pullHost` fields
accept a non-empty literal or `config.env(...)` string source. Authoring retains
the source reference without reading the environment; the selected implementation
plan materializes it before registry resolution. An unresolved host source fails
before NodePort discovery, and integer, URL and Secret bindings are not host
strings. Missing required configuration fails rather than selecting an ambient
address. Omitted NodePort `publishHost` retains its documented node-InternalIP
behavior. These inputs reuse typed configuration and one installation identity;
they neither own an injected installation nor qualify reachability or private
image delivery. A test-owned installation must supply its actual non-secret
connection through that binding, without a machine address in consumer source.

`ContainerRegistry.origin(config.env("REGISTRY_ORIGIN"))` and the owned
`HarborInstallation.typekro({ ...spec, exposure: { ...exposure,
externalUrl: config.env("REGISTRY_ORIGIN") } })` reuse that same string
configuration source. Authoring records the reference without reading its value;
the selected plan materializes the installation and registry endpoint together
before TypeKro or Alchemy execution. Unresolved sources fail before endpoint/TLS
resolution. The existing credential-free HTTP(S) origin codec is shared with the
compiler, so case/default-port/root-slash normalization preserves one installation
authority; userinfo, non-root paths, query and fragment are rejected by runtime
resolution and compilation. Integer, URL-object and Secret sources are not string
origins. Native TypeKro receives a materialized string, not an environment binding.
The owned installation validates its origin even without a registry consumer;
publisher TLS selection uses that canonical materialized authority, including
case-insensitive HTTP scheme spelling.
This changes no lifecycle, dependency owner or endpoint discovery policy. Source
acceptance, exact adoption and the original physical bootstrap remain required.

The maintained physical Harbor probe projects a supplied test-installation
`registryOrigin` into that same NodePort `publishHost`; it verifies the HTTP port
and rejects credentials, paths, query and fragment before publisher effects.
Omitted origins preserve the documented selected-node route. This is test
connection wiring, not another registry API or a physical delivery pass.

The original explicit `endpoint` plus push/pull Secret form remains supported
for an existing project. The typed installation branch additionally permits
an Alchemy-managed project on either a TypeKro-owned or external installation.
When two projects reuse one installation binding, resolution must produce one
installation implementation and physical node with two dependent project
nodes. Duplicating the installation under each registry binding does not
implement the shared-dependency contract.
The same rule applies at every provider seam: owned infrastructure and typed
injection of an existing installation must converge on one selected dependency
identity. Neither form may hide lifecycle authority in a consumer constructor.
Resolution must fail before effects if the installation, endpoint, Secret authority or
dependency graph is absent or inconsistent. It must never infer an ambient
Harbor singleton from `KubernetesCluster.current()`/`.external()`, invent
credential values or create a hidden Harbor installation.

For an AWS-hosted Kubernetes path, the injected TypeKro production Harbor
installation must have its production TLS, storage, database and cache shape;
the development HTTP NodePort installation does not qualify it. Close this
discrepancy only after the public signature and exact package consumer,
selected Alchemy/TypeKro graph, physical publish by digest and private node
pull, and retained-state migration have been qualified together.

`Database.postgres.local()` now declares an experimental native implementation with retained storage and immutable config/Secret source references. The no-argument form requires explicit execution bindings for a qualified image, Docker context, reserved port and private credential/bootstrap artifacts. A maintained CLI integration adapter supplies its exact constructor registration to the existing contribution pass; no additional resolver or global deployment-family selector is introduced.

Model, query and stream graphs support a provider-referenced connection alongside the compatible Kubernetes Secret shape. That reference must agree with the declared database authority. Kubernetes emitters reject an unresolved native reference rather than inventing Secret resources. On the maintained local source path, API-owned admission now reissues compiler selection, validates ready retained state, re-observes the complete physical sibling set before and after restricted SQL readiness, and supplies one ephemeral capability per canonical implementation to all of its declared consumer slots. Credentials remain non-enumerable and unpersisted. Released v0.7.1 migration, installed-artifact adoption, physical provider qualification and the final packaged starter journey remain open. See [local PostgreSQL integration](local-postgres-provider-integration.md) for source ownership and evidence boundaries.
