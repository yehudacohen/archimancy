# Composition and deployment grouping

Use this reference when designing or reviewing service decomposition, where handlers run, shared workers, process
counts or deployment cost. It complements [construct selection](construct-guide.md); it is not a new component DSL
or deployment authorization. Each rule names the source that owns it. Recheck that source in the installed
artifact and the selected profile before applying a rule: source support is not deployed qualification.

The model in one line: you write a program of building blocks; modules group code by feature; profiles inject the
infrastructure; the compiler decides the processes.

## Four boundaries, not one

| Boundary | Decide | Does not imply |
| --- | --- | --- |
| Feature (module) | Which feature owns state, invariants, public operations and dependencies? | One process, Deployment, database or transaction |
| Execution contract | Does a callback handle a request, run a model command, consume delivery, resume durable work or reconcile? | One service per callback family, or interchangeable retry and commit semantics |
| Physical placement | Which executable members share an artifact, process or container, Pod, scaling and shutdown lifecycle? | Sharing a Pod means sharing a process; sharing a provider means sharing execution |
| Authority and data | Which principal may perform which operation, on which data, through which capabilities? | Colocation, imports, references or group names grant access |

Start with the application's state and invariants, then select execution contracts, then choose the least
operationally expensive supported placement that satisfies isolation, capacity and recovery needs. Do not mandate
microservices everywhere or one process everywhere. A file, a module, the application graph and a deployable unit
are not synonyms.

## What composes a program

| Piece | Composes | Source |
| --- | --- | --- |
| `app(name)` | The one application graph | `packages/archimancy/src/application-builder.ts` |
| `module(name, options?, setup)` + `application.include(module)` | One feature's tables, models, routes and workflows. Inclusion is idempotent per module, refuses cycles and refuses two distinct modules with one name. A module's `schema` tables join the application's sole database binding, and its models inherit that binding's `processor` placement. | `packages/archimancy/src/application-modules.ts` (`module`, `ApplicationModuleContext`); `application-builder.ts` (`include`) |
| Typed capability injection | What code needs (`TransactionalDatabase.named('support')`), bound with `application.provide(...)` or `application.inject(...)` | `packages/archimancy/src/application-providers.ts` |
| Profile | One provider per capability plus defaults (`retention`, `deletionApproval`, `memberReplacement`, `layout`) | `packages/archimancy/src/application-assembly-profiles.ts` (`createApplicationAssemblyProfileCatalog`, `ApplicationAssemblyProfileDefaults`) |
| Fragment | A reusable set of profile choices, including `profile.defaults(...)` | `application-assembly-profiles.ts` (`profileFragment`) |
| Environments | `defineEnvironments(...)` registers one profile per environment (and `<environment>-<variant>` for Local variants); each runtime takes `fragments` | `packages/runtimes/src/environments.ts`, `local.ts`, `aws-eks.ts` |

Inclusion is not a deployment boundary. Two modules' models on one database share one command processor; their
workflows share a worker group. Keep related routes, models, events, workflows and policies near their feature
owner, and do not reorganize a mature repository to match a sample tree.

A module that calls `application.http(name)` declares a new HTTP server, which is a new process.
`application.http` refuses a second server with the same name (`application-builder.ts`, `typedHttp`). To keep one
server, declare it once and register the feature routes on it, for example in the application root.

## Decide sharing by behavior, not handler labels

Colocate compatible work when it has cohesive ownership, compatible trust and resource requirements, similar
release and scaling needs, and an acceptable shared failure and shutdown domain. Several related low-volume routes
belong on one server; several models on one database share a command processor.

Separate a workload for a concrete reason: latency-sensitive requests versus CPU-heavy processing, different
concurrency or backpressure, memory, native or GPU needs, credentials or untrusted execution that need a real
isolation boundary, independent availability or release ownership, or incompatible drain and recovery. A long
workflow wait is not a reason to hold an HTTP request or an actor turn open. Shared database infrastructure does
not require shared workers; separate workers do not create separate data authorities.

Do not copy worker supervision, broker polling, workflow dispatch or admission into an HTTP handler to get a
one-container topology. A call to a managed workflow stays a managed boundary even when its definition lives in
the same feature: keep its operation identity, durable admission, result observation, cancellation and retries.

## What the compiler groups

| Unit | Members and default | Explicit choice and limits | Source |
| --- | --- | --- | --- |
| HTTP server | Every route on one `application.http(name)`; one unit per call | No merge of several servers yet | `packages/archimancy/src/application-http.ts` (`createApplicationHttpServer`); `packages/compiler/src/application-http/index.ts` (`emitGeneratedApplicationHttpServers`) |
| Command processor | Every model command on one database binding: the binding's `processor.group`, else `<database>-commands` | `processor: { group }` on a model gives it its own processor. Processor options without a group are refused (they would configure every model on the database). Members must share the PostgreSQL connection domain, image and deployment policy. | `packages/archimancy/src/application-models.ts` (`resolveApplicationCommandProcessor`, `recordApplicationModelCommandGraph`, `assertApplicationProcessorRuntimeCompatibility`); `application-processor-policy.ts`; test `packages/archimancy/test/command-processors-per-database.vertical.test.ts` |
| Workflow worker group | Every workflow, step and saga with the same `worker.group`. Default: the Hatchet engine's `name`, or `archimancy-<pool>` for `WorkflowEngine.rivet` | Members of one group share one worker, so conflicting options (the same option with different values) are refused at build with `WORKFLOW_WORKER_OPTIONS_CONFLICT`. An option a member leaves out inherits from the others; `workingSetMiB` takes the largest. Declare each option once, or give every member the same value. | `packages/archimancy/src/application-workflow-registration.ts` (`workflowWorkerGroup`, `declareWorkflowWorkerOptions`) |
| Stream processor | One `.on.create(...)`, `.onEvent(...)` or `.onBatch(...)` handler; its own unit by default | Handlers with the same `processor.group` run in one process, each member a worker thread with its own checkpoint, connection, database role and concurrency. Members must share namespace, image, replicas, enablement, resources, node selector, disruption and workflow credential. Groups run on the Local and Kubernetes targets; the AWS execution targets refuse them. Each stream processor requires `replicas: 1`. | `packages/archimancy/src/application-reactive.ts` (`registerApplicationStreamProcessorInternal`); `packages/compiler/src/application-reactive/index.ts` (`emitStreamProcessorBatch`, `assertStreamProcessorGroupCompatible`, `bundleStreamProcessorGroup`); `packages/archimancy/src/stream-processor-group.ts`; test `packages/archimancy/test/application-stream-worker-groups.vertical.test.ts` |
| Query gateway | The queries, commands and subscriptions it lists; one per `application.gateway(...)`, plus one generated `<server>-http-query-receiver` per namespace for HTTP query routes no gateway serves | A layout `http` partition can split queries off | `packages/archimancy/src/application-builder.ts` (inferred receiver); `application-reactive.ts` (`ApplicationGatewayOptions`) |
| Projection, search index, feed | One each | | `packages/compiler/src/application-reactive/index.ts` |
| Schedule control | One per application with schedules | | `application-reactive/index.ts` (`applicationNeedsScheduleControl`) |
| Job controller | One for every job of the selected `JobRuntime` | | `packages/compiler/src/application-jobs/index.ts` |
| AI agent, MCP server, lakehouse publication, operator | One each | | `packages/compiler/src/application-agents/`, `application-mcp/`, `application-lakehouse-publishers/` |
| Application host | At most one; it serves the web artifact and does not absorb processors or workers | | `packages/compiler/src/application-host/index.ts`, `local.ts` |

The same `group` string in different families never merges them: command processors are `processor.<group>`,
worker groups `workflow-worker.<group>` and stream groups `streamProcessorGroup.<group>`, three separate units.
Neither does one module, one file or one namespace. No setting runs HTTP, workflow and stream execution in one
process. Do not manufacture one through casts, graph edits, arbitrary placement metadata or a second supervisor.

## Local processes and Kubernetes Pods

**Local** starts one Alchemy-managed process per runtime artifact, named `runtime:<role>:<node>` (for example
`runtime:http:server.api`). A stream processor group is one artifact and so one process. Sources:
`packages/compiler/src/pipeline/runtime-artifact-inventory.ts` (artifact families);
`packages/deployment-compiler/src/local-runtime-workload-contributions.ts` (one process node per artifact).

**Kubernetes** gives each artifact a container. HTTP servers, command processors, worker groups, agents, MCP
servers and jobs keep their own Deployments. `consolidateGeneratedApplicationReactiveResources` packs reactive
artifacts into shared Pods, up to `DEFAULT_REACTIVE_WORKER_CONTAINERS_PER_POD` (8): gateways without their own
ServiceAccount or RBAC share Pods by namespace, replicas and materialization condition
(`reactiveArtifactGroups`); projection, search, stream and feed workers share Pods when their Deployment and Pod
settings, volumes, disruption and metadata are compatible (`planReactiveWorkerPools` in
`application-reactive/worker-pools.ts`), and an artifact with resources of its own stays dedicated. Containers in
one Pod keep their own process, checkpoint, retry and health identities: Pod packing is not process sharing. When
the AWS EKS product deploy compiles with platform bindings, `maxContainersPerPod` is 1, because each workload has
its own database credential and Pod Identity (`packages/compiler/src/pipeline/index.ts`).

## Count processes, and split on recorded evidence

Many workflows in a few groups are a few processes; many `application.http(...)` servers or distinct group names
are many. Every process adds startup time, a connection pool and lock contention. Keep servers and groups few,
organize code with modules and folders instead, and state the resulting process count when a review adds one.

Split only for a reason you can name and record: measured load from the application's own telemetry, an authority
envelope that must not share credentials, a failure domain the application cannot share, a release or scaling
cadence that is actually independent, or a different runtime (browser, GPU, language). Two units of one kind with
the same authority envelope should not be separate. Same-user processes on one host are not strong secret
isolation.

Review checklist for a new server, worker group or processor: what differs from an existing one in authority, load,
failure domain, cadence or runtime (if nothing, merge it); how many processes Local runs afterwards; and whether
any identity embeds a process or workload name.

## Production layouts: choose placement in a profile, not in source

Source keeps its fine-grained placement, the Local default and the easiest to debug. A layout regroups the same
units for one profile. It is plain data in `profile.defaults({ layout })`; put it in a `profileFragment` and pass
the fragment to each runtime that should use it (`defineLocalRuntime({ variants: { production: { fragments } } })`
yields a `local-production` profile).

```ts
const productionLayout = profileFragment('inbox.production-layout', profile => {
  profile.defaults({ layout: {
    workers: [{ name: 'pipeline', members: [{ remaining: true }] },
      { name: 'retention', members: ['retention'], reason: 'authority', note: 'only holder of the delete credential' }],
    commands: [{ name: 'commands', members: [{ database: 'support' }] }],
    streams: [{ name: 'reactions', members: [{ database: 'support' }] }],
    http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous reads hold only their read grants',
      members: [{ gateway: 'public', queries: 'anonymous' }] }],
  } });
});
```

- Members are logical names: authored worker groups, command processor names (`<database>-commands` or the
  binding's group), stream processor names, `{ database }` for every unit of that kind on a database (a named
  member elsewhere wins), and `{ remaining: true }` once in `workers`. A kind the layout lists must place every
  unit exactly once; kinds it omits keep source placement.
- Group names are lowercase DNS labels of at most 52 characters, unique across the layout.
- Workers merge into one worker: replicas and task and durable slots are the largest member's, and the working
  set the largest declared, unless `deployment` sets them; egress, scaling and engine must match. Commands merge
  into one processor; members need one deployment policy (or `deployment: { replicas, concurrency }` on the
  group), one image and one event log. Stream processors join one process group. Command and stream groups hold
  one database.
- Every group after the first of its kind (per database for commands and streams) needs `reason` (`authority`,
  `load`, `failureDomain`, `cadence`, `runtime`) and a one-line `note` of at most 160 characters. Every `http`
  group needs both.
- An `http` group is exactly one gateway partition: listed query ids or handles, or `'anonymous'` for every query
  declared public with anonymous access. The partition is its own workload with no commands, and its role reads
  only its queries' tables plus the framework tables. A layout that moves every operation off a gateway is
  refused. HTTP server groups are not available.
- **Least privilege:** a merged worker or command group's role holds the union of its members' grants.
- A worker merge that puts a parent and an awaited child workflow in one pool, or creates a cycle across groups,
  is refused; authored same-group cycles are left to compiler diagnostics.
- Refusal codes: `LAYOUT_INVALID` (shape), `LAYOUT_UNIT_UNPLACED`, `LAYOUT_UNIT_DOUBLE_PLACED`,
  `LAYOUT_UNKNOWN_NAME`, `LAYOUT_SPLIT_REASON_REQUIRED`, `LAYOUT_WORKER_GROUP_EGRESS_MIXED` (and `_SCALING_MIXED`,
  `_ENGINE_MIXED`), `LAYOUT_WORKER_POOL_CYCLE`, `LAYOUT_GROUP_SPANS_DATABASES`, `LAYOUT_GROUP_DEPLOYMENT_MIXED`,
  `LAYOUT_GROUP_NAME_COLLISION`, `LAYOUT_GATEWAY_PARTITION_EMPTY`. Only `LAYOUT_INVALID` has a diagnostics
  registry entry.

Sources: `packages/core/src/application-layout.ts` (`snapshotApplicationLayout`, `applicationGraphWithLayout`,
`applicationLayoutGroups`, `assertLayoutWorkersAcyclic`); `packages/archimancy/src/application-assembly-profiles.ts`
(`snapshotProfileLayout`); `packages/compiler/src/pipeline/index.ts` (`selectedApplicationLayoutGraph`); tests
`packages/archimancy/test/application-layout.vertical.test.ts`, `packages/compiler/test/production-layout.vertical.test.ts`.

## Identity and retained deployments

Re-packing a retained deployment is a deployment-state transition, not a rename. Workload identities
(`runtime:<role>:<node>`) name the Alchemy resources, the per-workload PostgreSQL login roles
(`packages/deployment-compiler/src/local-workload-database-access.ts`, `docs/per-workload-postgres-roles.md`) and
the Kubernetes objects. A command layout renames the merged processor to `processor.<group>` and its generated
resources, including its event consumer (`renamedProcessorResources`); a worker layout renames the worker to
`workflow-worker.<group>`; a stream layout keeps each stream processor's node and checkpoint but moves it into
`streamProcessorGroup.<group>`. Read the plan and confirm that consumers, cursors and checkpoints carry over
before changing placement of a deployment that holds data. Derive durable identities from semantic names, never
from process, group or layout names, and keep no authoritative state in process memory (caches, clients and
readiness state may be local).

## Verify physical placement

Trace the smallest affected path:

```text
public handler/operation -> semantic execution node -> artifact digest + executionNodeIds
  -> selected workload -> process/container environment scope -> identity + required capabilities
```

Use existing inspection rather than another topology catalog:

- `applicationGraphFor(composition)` lists the units; `applicationGraphWithLayout(graph, profile.plan().profile.layout)`
  and `applicationLayoutGroups(...)` from `@archimancy/core/layout` show a layout's effect; `explainApplicationGraph`
  carries each placed node's `layout` (kind, group, members, reason, note).
- At every Local Ready, `process-manifest.json` in the run's state directory under `.archimancy/local/` lists each
  live process with kind, group, units, workload and layout reason
  (`packages/deployment-contract/src/local-process-manifest.ts`).
- `ApplicationRuntimeArtifact.executionNodeIds` and `processGroupMembers` identify executable membership;
  `databaseConsumerNodeIds` identifies data dependencies and is a different set
  (`packages/deployment-contract/src/runtime-artifact.ts`). Workload access plans and `environmentScopes`
  distinguish shared process environments from separate containers
  (`packages/deployment-compiler/src/runtime-access-plan.ts`). These are compiler and deployer evidence to read,
  not authoring knobs.
- `archimancy plan --format json` lists the physical resources a cluster deploy would create.

Check that the emitted artifacts contain the intended members, the selected lifecycle launches them as intended,
and replicas, concurrency, readiness and drain apply at the right boundary. Importing or calling a handle does not
prove the target implementation is linked into the caller. A processor or group rename may change generated
ownership and routing; it is not automatically a cosmetic refactor.

Review the physical union of capabilities, Secrets, mounts and network access in a shared workload. An admitted
operation policy does not make mutually distrustful code in one process a hard security boundary. Use a real
process, container or workload boundary when the threat model requires one.

Test the original public behavior and the affected failure mode (request latency under batch load, concurrent
mutation, consumer retry and checkpoint, worker drain or restart). A structural graph test proves grouping, not
physical startup, resource savings or restart recovery.

## When the desired topology is not supported

Classify the result with the skill's friction categories. An existing supported grouping the application does not
use is an adoption issue. A needed cross-family execution host, or merging HTTP servers, is a generic framework
capability that is not available today; establish its contract gap before proposing it, and do not add it to a
release bar by default.

Describe the desired members, why separate workloads fail a measured requirement, the current graph, artifact and
physical placement, the owning limitation and the smallest reproduction. Route generic work to Archimancy while the
application continues independent work. Keep source and module colocation if it helps, without claiming physical
fusion. Do not weaken durable delivery, isolation or authority to get a preferred deployment diagram.
