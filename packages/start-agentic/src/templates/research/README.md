# archimancy-template-project

This is an Archimancy Agentic Start application built on the official TanStack
Start file-router scaffold. The code in `src/` is ordinary application-owned
TypeScript: edit it freely. The maintained `@archimancy/*` packages provide the
identity, database, workflow, event, object, AI, authority, deployment, and
operations contracts without copying their implementation into this project.

## First working loop

The Starter profile is credential-free and deliberately non-production. It
still uses the same typed provider contracts as Dedicated and External.

```sh
bun run check
bun run doctor       # read-only project, environment-name, and cluster checks
bun run deploy       # requires package.json archimancy.context or --context
bun run dev           # web-only process; useful for UI-only work
bun run dev:cluster   # credential-free Starter + in-cluster Vite hot reload
bun run dev:live      # live providers + the same in-cluster hot reload
bun run status
bun run destroy
```

`bun run dev:cluster` selects the credential-free Starter installation and
applies a TypeKro aspect that runs Vite in the graph-owned ApplicationHost.
`bun run dev:live` selects `kubernetes/application.developer.yaml` and resolves
OpenRouter and Stripe credentials from the operation host. Only an allowlist of
source and build files is mounted; `.env`, Git data, and deployment state never
enter the pod. A local Vite process is web-only because routes that open
authenticated database sessions require the cluster services.

Local source mounting requires a cluster whose nodes share the host filesystem.
Archimancy recognizes OrbStack, Docker Desktop, and Rancher Desktop automatically
and fails before deployment on other contexts. Set
`ARCHIMANCY_DEVELOPMENT_SHARED_FILESYSTEM=1` only when a different local cluster
provides the same guarantee.

Environment-backed credentials are not limited to development. A Dedicated
installation may explicitly set `credentialSource.kind: hostEnvironment` and
use the same `.env`-to-Kubernetes-Secret flow without enabling the hot-reload
aspect. Choose `existingSecret` when credentials are managed outside Archimancy.
In both cases, secret values stay out of YAML, the deployment graph, and Alchemy
state.

The CLI never adopts kubectl's ambient context. Generate with
`--context <name>`, add `archimancy.context` to `package.json`, or pass
`--context <name>` to deployment commands.

## Profiles

- **Starter** is a small, credential-free, non-production Kubernetes installation.
- **Developer** keeps Starter-sized stateful services while using live
  OpenRouter and Stripe providers supplied through operation-host bindings.
- **Dedicated** owns production-grade dependencies in the application graph.
- **External** binds explicitly external services and never silently adopts
  their lifecycle.

Profile choice is installation data in `kubernetes/application.yaml`, not an
environment switch. Copyable Dedicated and External examples live beside it.
Provider-specific Ory, Hatchet, Envoy, OpenSearch, Rook, NATS, CNPG, and
ClickHouse settings stay at this installation boundary.

The generated commands currently use a compatibility split between the typed
assembly profile and the legacy installation `spec.profile` input. This is not
the target two-selector API. Provider customization belongs in typed
`agenticProfilesWith(...)` overrides and the selected implementation graph;
retiring legacy input requires an identity- and state-preserving migration.
The current Starter object store remains graph-owned Kubernetes infrastructure,
not a service the standalone web process or local supervisor may replace.

## Migration sources

Drizzle owns `drizzle/meta/_journal.json` and its journaled SQL. The generated
catalog seed lives separately in `drizzle-after-framework/`, declared through
the existing `afterFramework` option in `src/providers.ts`. This layout is for
a fresh seed after its table/framework prerequisites. It is not a migration
procedure for applied sources: moving their phase changes durable identity and
cannot preserve a required pre-framework or interleaved dependency.

## Where to build

- `src/app.ts` declares the application and installation contract.
- `src/providers.ts` includes the maintained profiles and typed overrides.
- `src/features/**/schema.ts` declares Drizzle-native models once.
- `src/features/**/model.ts` contains views, callbacks, workflows, tools, and
  explicit typed authority.
- `src/routes/` is ordinary TanStack Start UI.
- `src/application.ts` is the compiler-discovered public application facade.
- `kubernetes/` contains editable installation inputs.
- `.archimancy/` and generated Drizzle/route artifacts are inspectable build
  output; do not hand-edit them.

Add a model with `model(...)`, a one-time read with `Model.query(...)` or a
reactive read with `Model.view(...)`, a durable function with `workflow(...)`,
an agent with `application.agent(...)`, and a tool by passing a typed callable
directly. Grant authority explicitly with `Role.can(...)`; reachability never
creates permission.

## Verification and deployment

```sh
bun run typecheck
bun run test
bun run lint
bun run check         # types, graph build, migrations, and focused tests
bun run doctor        # check prerequisites without reading .env values
bun run plan          # inspect .archimancy/deploy before applying
bun run deploy
bun run status
bun run destroy
```

Starter lineage: `agentic@0.1.0`, tracked in `.archimancy-start.json` for
deterministic three-way update reporting;
generator `@archimancy/start-agentic@0.7.0`;
TanStack CLI `0.70.1`;
TanStack Start `1.168.28`.
