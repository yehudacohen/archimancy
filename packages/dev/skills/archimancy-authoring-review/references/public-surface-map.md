# Public surface → guide coverage

Use this reference for completeness audits and when a public API changes. Ordinary application work starts with the [construct guide](construct-guide.md); do not load the large machine map by default.

## What is accounted for

Baseline inspected: maintained v0.9 source `4c2e5cf4a`, 2026-12-10 (first mapped at `d8ec73b4`, 2026-10-24). This is a source/guidance baseline, not an installed consumer or release qualification.

The [machine map](public-surface-map.json) assigns each current public package/export entrypoint and every inventoried exported symbol either a guide route or an explicit exclusion. Most symbols inherit their entrypoint's route; all 2,722 umbrella-root symbols have exact name dispositions because that root mixes authoring, types, upstream re-exports and runtime seams. The 353 explicitly value-exported names and 16 star-export edges are checked separately against source syntax. There is no automatic “new unknown API is covered” fallback.

The baseline accounts for **79 packages, 351 entrypoints, 12,646 symbol occurrences and three CLI commands**, plus **1,509 grouped exported declarations across 48 nested authoring source files**. Re-exported names count once per entrypoint, not once globally. Nested fingerprints include overload signatures, generic constraints/defaults, type-literal/mapped/intersection members, inherited-interface clauses, class-member modifiers/optionality and helper-object member names while excluding function implementations. An independently checked source-file set detects removal of an entire nested source disposition. This catches changes such as adding a handle method or protocol helper without needing a full workspace type checker.

“Covered” means **construct-selection/boundary guidance and a route to the owning contract**, not a complete tutorial for every field/overload. “Excluded” is a deliberate scope decision with a reason, not missing bookkeeping, private status, deprecation, removal or permission to bypass that API. Pure data types, runtime kernels, adapter recipes and upstream factory manuals can legitimately be excluded from this authoring skill.

### Manifest supplements

When a package manifest exposes a subpath that the recorded `docs/v0.9-public-contract.json` lacks, the map accounts for it as a `manifestSupplements` entry (with its conditional signatures) rather than editing the owner's inventory. There are none at this baseline: `@archimancy/deployment-contract/value-digest` is now in the inventory. The checker refuses a supplement once the inventory includes its entrypoint. Conditional export maps and command definitions are fingerprinted for every package.

## Reproduce and inspect a disposition

From the matching repository root, using its existing TypeScript dependency:

```sh
node packages/dev/skills/archimancy-authoring-review/scripts/check-public-surface.mjs
node packages/dev/skills/archimancy-authoring-review/scripts/check-public-surface.mjs \
  --lookup @archimancy/archimancy . actor
node packages/dev/skills/archimancy-authoring-review/scripts/check-public-surface.mjs \
  --lookup @archimancy/deployment-contract ./value-digest digestApplicationDeploymentValue
```

For an installed skill outside the repository, pass `--repo /absolute/path/to/matching-source`. The checker is read-only: it does not build, instantiate the graph, use credentials, type-check the workspace, deploy, install or publish. Run it only where the existing TypeScript dependency resolves; no package installation is implied.

When public surface changes, regenerate the derived parts (counts, digests, symbol lists, stale removals) with `node packages/dev/skills/archimancy-authoring-review/scripts/update-public-surface-map.mjs --write`, never by hand. It keeps existing routes and routes each new name by the tables in that script; a name the tables do not route is listed and the run fails, so add the route (a guide topic or an exclusion) there. The repository's `check:merge` runs the checker (`check:authoring-skill-surface`, about two seconds, no build), so an unrouted public name fails the merge gate.

It rejects missing/stale package, entrypoint, symbol, command, root-export and nested-declaration dispositions, changed export conditions, changed grouped signatures and invalid guide anchors. `packages/dev/test/skills.vertical.test.ts` also exercises omission/drift refusal and lookup behavior. These are accounting/navigation tests, **not** proof that a suggested composition works at runtime.

## Guide routes

| Topic | Guide boundary |
| --- | --- |
| `actors` | [Actor declarations, protocol, turns, realtime, alarms, migrations](construct-guide.md#actors-and-realtime) |
| `execution` | [Jobs, workflows, schedules, signals, Sagas](construct-guide.md#jobs-schedules-signals-and-sagas) |
| `models`, `patches` | [Native models, conventional operations, ordinary domain functions/Edit](construct-guide.md#models-and-native-database-operations); [explicit clearing](construct-guide.md#partial-updates-and-explicit-clearing) |
| `reconcile` | [Managed models and SDK/operator convergence](construct-guide.md#managed-models-and-kubernetes-operators) |
| `reactive`, `queries` | [Events, pure projections, delivery](construct-guide.md#events-projection-purity-and-live-delivery); [reads, search, finite batches](construct-guide.md#query-search-and-index-distinctions) |
| `storage` | [Objects, verification, analytics, lakehouse](construct-guide.md#object-storage-analytics-and-lakehouse) |
| `gateways`, `authority` | [Transport selection](construct-guide.md#gateways-and-transport-selection); [HTTP, identity, grants and MCP](construct-guide.md#http-identity-authority-and-mcp) |
| `failures` | [Rejection, conflicts, execution versus observation, unknown outcomes](construct-guide.md#failure-handling-and-outcome-observation) |
| `ai` | [AI/ML, specialized agents and maintained SaaS modules](construct-guide.md#ai-ml-and-maintained-components) |
| `assembly`, `supporting` | [Modules/profiles/bindings](construct-guide.md#application-assembly-and-providers); [composition and deployment grouping](system-boundaries.md); [queue/log/counter/credential/host/configuration choices](construct-guide.md#supporting-capabilities-and-graph-configuration) |
| `telemetry` | [Observability policy and operational evidence](construct-guide.md#observability-and-operational-evidence) |
| `browser`, `journeys` | [Clients, hooks, SSR and Starts](construct-guide.md#browser-integration-and-starts); [journeys/development](construct-guide.md#journeys-and-testing) |

## Deliberate exclusions

| Disposition | Why outside detailed authoring guidance |
| --- | --- |
| `excluded-contract` | Supporting data/schema/wire/type fields. Their owning declarations remain authoritative; they are not new execution constructs. |
| `excluded-runtime` | Runtime stores, resolvers, dispatch, codecs, migrations, hydration and lower-level constructors. Public extension APIs are not automatically a business-code recipe. |
| `excluded-provider` | Adapter-specific physical configuration and implementation manuals. The semantic binding/selection boundary is covered; exact adapter contracts and qualification must still be read. |
| `excluded-deployment` | Compiler/deployer/migration/CLI implementation and operational runbooks. No execution authority follows from this skill. |
| `excluded-tests` | Deterministic/conformance/testing constructors. Useful at the named test boundary, not a production guarantee. |
| `excluded-compat` | Historical/default/target compatibility surfaces. Preserve owning migration/support contracts; do not extend competing assembly policy. |
| `excluded-upstream` | TypeKro/Kubernetes/factory detail already owned upstream. Reuse it without copying the upstream API manual here. |
| `excluded-builder` | Specialized Builder workspace/UI/coordinator/agent transport internals, not application-runtime constructs. |
| `excluded-root-reexports` | Exact remaining umbrella names: supporting or advanced/upstream re-exports, individually enumerable in the machine map. Not presumed absent or private. |

Notably, current domain behavior uses ordinary named functions and `Model.edit(...)`. Historical command DSL/registrar exports do not restore a public custom `Model.on.command(...)` API. Likewise an exported runtime installer, deterministic constructor or proposed process-actor RFP is not a new production authoring primitive.

## Package and entrypoint accounting

Every actual entrypoint is listed individually in the machine map, with exact source, exported-symbol count/digest, guide topic and conditional export-map fingerprint. This compact table shows package totals; mixed packages use explicit per-entrypoint dispositions. Commands are mapped even for a package with no module exports.

| Package | Entrypoints | Routes/exclusions |
| --- | ---: | --- |
| `@archimancy/agent-control` | 1 | `ai` |
| `@archimancy/agents` | 2 | `ai` |
| `@archimancy/ai` | 1 | `ai` |
| `@archimancy/ai-tanstack` | 2 | `browser` |
| `@archimancy/approvals` | 3 | `authority` |
| `@archimancy/archimancy` | 87 | `supporting`, `actors`, `storage`, `reconcile`, `excluded-root-reexports`, `excluded-contract`, `excluded-runtime`, `ai`, `assembly`, `queries`, `reactive`, `failures`, `authority`, `models`, `execution`, `gateways`, `patches`, `browser`, `excluded-upstream`, `excluded-tests`, `telemetry`, `excluded-compat`, `excluded-provider`, `excluded-deployment` |
| `@archimancy/artifacts` | 2 | `ai` |
| `@archimancy/billing` | 5 | `ai`, `excluded-runtime` |
| `@archimancy/billing-stripe` | 1 | `excluded-provider` |
| `@archimancy/biomancy` | 2 | `excluded-provider` |
| `@archimancy/browser` | 1 | `actors` |
| `@archimancy/browser-process` | 1 | `excluded-provider` |
| `@archimancy/celld-operator` | 3 | `excluded-provider`, `excluded-tests` |
| `@archimancy/cli` | 2 | `excluded-deployment` |
| `@archimancy/client` | 2 | `browser`, `telemetry` |
| `@archimancy/code-agent` | 5 | `ai`, `excluded-runtime`, `excluded-tests` |
| `@archimancy/compiler` | 9 | `excluded-deployment`, `excluded-runtime` |
| `@archimancy/conversations` | 3 | `ai`, `excluded-runtime` |
| `@archimancy/core` | 8 | `excluded-contract`, `authority`, `excluded-deployment`, `assembly`, `excluded-runtime` |
| `@archimancy/data-lifecycle` | 2 | `ai` |
| `@archimancy/definitions` | 2 | `assembly`, `excluded-contract` |
| `@archimancy/deployment-alchemy` | 9 | `excluded-deployment`, `excluded-runtime` |
| `@archimancy/deployment-compiler` | 7 | `excluded-deployment`, `excluded-runtime` |
| `@archimancy/deployment-contract` | 2 | `excluded-deployment` |
| `@archimancy/deployment-provider-harbor` | 1 | `excluded-deployment` |
| `@archimancy/deployment-provider-kubernetes` | 1 | `excluded-deployment` |
| `@archimancy/deployment-provider-oci` | 1 | `excluded-deployment` |
| `@archimancy/deployment-typekro` | 1 | `excluded-deployment` |
| `@archimancy/dev` | 7 | `excluded-builder`, `journeys` |
| `@archimancy/documents` | 2 | `ai` |
| `@archimancy/evals` | 2 | `ai` |
| `@archimancy/hono` | 1 | `gateways` |
| `@archimancy/identity` | 3 | `authority` |
| `@archimancy/identity-ory` | 1 | `excluded-provider` |
| `@archimancy/identity-postgres` | 1 | `excluded-provider` |
| `@archimancy/integrations` | 2 | `ai` |
| `@archimancy/knowledge` | 2 | `ai` |
| `@archimancy/mcp` | 5 | `authority`, `excluded-runtime` |
| `@archimancy/ml` | 5 | `ai`, `excluded-tests`, `excluded-provider`, `excluded-runtime` |
| `@archimancy/notifications` | 5 | `ai`, `excluded-runtime` |
| `@archimancy/notifications-smtp` | 1 | `excluded-provider` |
| `@archimancy/operations` | 4 | `authority`, `excluded-deployment`, `excluded-tests` |
| `@archimancy/operations-ui` | 5 | `telemetry`, `excluded-contract` |
| `@archimancy/react` | 4 | `browser`, `telemetry` |
| `@archimancy/research` | 4 | `ai`, `excluded-runtime` |
| `@archimancy/runtime` | 13 | `excluded-runtime`, `excluded-tests` |
| `@archimancy/runtime-agent-substrate` | 1 | `excluded-provider` |
| `@archimancy/runtime-ai` | 1 | `excluded-runtime` |
| `@archimancy/runtime-aws` | 8 | `excluded-runtime` |
| `@archimancy/runtime-celld` | 2 | `excluded-runtime` |
| `@archimancy/runtime-contract` | 1 | `excluded-runtime` |
| `@archimancy/runtime-duckdb` | 2 | `excluded-runtime` |
| `@archimancy/runtime-hatchet` | 1 | `excluded-runtime` |
| `@archimancy/runtime-kubernetes` | 7 | `excluded-runtime` |
| `@archimancy/runtime-nats` | 4 | `excluded-runtime` |
| `@archimancy/runtime-opensearch` | 1 | `excluded-runtime` |
| `@archimancy/runtime-otel` | 2 | `excluded-runtime` |
| `@archimancy/runtime-postgres` | 12 | `excluded-runtime` |
| `@archimancy/runtime-rivet` | 9 | `excluded-runtime` |
| `@archimancy/runtime-s3` | 1 | `excluded-runtime` |
| `@archimancy/runtime-satellite` | 12 | `excluded-runtime`, `excluded-tests` |
| `@archimancy/runtimes` | 3 | `assembly` |
| `@archimancy/sdk` | 2 | `reconcile`, `excluded-runtime` |
| `@archimancy/search` | 1 | `queries` |
| `@archimancy/server` | 7 | `browser`, `excluded-runtime` |
| `@archimancy/start-agentic` | 8 | `browser`, `excluded-runtime` |
| `@archimancy/studio` | 5 | `journeys` |
| `@archimancy/tanstack-start` | 3 | `telemetry`, `browser` |
| `@archimancy/testing` | 5 | `journeys`, `excluded-tests` |
| `@archimancy/typekro-adapter` | 2 | `excluded-deployment` |
| `@archimancy/typetainer` | 1 | `supporting` |
| `@archimancy/usage` | 8 | `ai`, `telemetry`, `excluded-runtime` |
| `@archimancy/vite` | 1 | `browser` |
| `@archimancy/web-retrieval-http` | 2 | `excluded-provider`, `excluded-runtime` |
| `@archimancy/web-search` | 5 | `ai`, `excluded-runtime` |
| `@archimancy/web-search-searxng` | 2 | `excluded-provider`, `excluded-runtime` |
| `@archimancy/webhook-schemes` | 3 | `authority`, `excluded-tests` |
| `@archimancy/workspaces` | 1 | `models` |
| `create-archimancy` | 1 | `browser` |

## How to maintain it without inventing completeness

1. Inspect the changed public contract, examples/regressions and consumer artifact; choose guidance or a specific exclusion. Update the guide first if a new semantic choice is introduced.
2. Reconcile the package/entrypoint inventory, exact root names and nested declarations in the machine map. Never silence drift by deleting a surface or assigning an unexamined new primitive to a catch-all. Root overrides take precedence over entrypoint defaults; supporting types may inherit a family route without gaining a tutorial.
3. Run the bounded checker/discovery tests and a proportionate realistic authoring review. Do not treat counts, anchors or fingerprints as semantic correctness tests.
4. Use the existing full public-contract generator/owner release gates when fresh TypeScript-resolved symbols, diagnostics, CLI or environment inventories are required. This skill checker deliberately does not replace them, expand arbitrary TypeScript inferred types, or certify every transitive upstream method. Those details are explicitly outside this guide's construct-selection scope.

If a source/manifest change is outside the frozen 48 nested files and does not change the recorded symbol inventory, the bounded checker may not detect its type-level semantics. That is why source review, authoritative contract regeneration and real authoring/provider evidence remain separate. This map makes **scope and exclusions exhaustive for the named baseline**, not all possible future behavior proven.
