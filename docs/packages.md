# Packages and modules

Archimancy publishes small packages so applications can select capabilities and
providers without installing unrelated product modules. Most application code
starts with `@archimancy/archimancy`; the other packages are focused integration,
provider, runtime, deployment, or tooling boundaries.

Generated Agentic Start applications pin `@effect/platform-node-shared` to
`4.0.0-rc.110` in their root package overrides while Archimancy uses the matching
Effect prerelease. This keeps Bun from resolving a later prerelease through
`@effect/platform-node` that imports APIs absent from the pinned `effect` package.
Existing applications consuming this prerelease cohort need the same root override
and a regenerated lock before using the Alchemy plan host.

Package manifests cover declaration dependencies as well as executable imports.
Core's operator container recipe uses the small, portable Typetainer contract,
which Core declares directly. Compiler/kernel migration participant metadata
lives in the portable deployment-contract package; the existing processor-runtime
type exports remain available without making the compiler depend on the authoring
package. These supported metadata exports are preview/experimental and do not
grant migration or database authority.
Core's object references are portable metadata rather than generated Kubernetes
SDK types. Optional deployment metadata also supports ordinary strict TypeScript
settings without requiring exact-optional mode or widening the JSON value algebra.

## Foundation and authoring

Local execution tooling has narrower contracts than its package defaults.
`@archimancy/deployment-alchemy/local-postgres` is a supported preview boundary
with experimental stability, including its planning, observation and API-owned
lifetime handles. Compiler root bridges `compileApiLocalApplicationRuntime` and
`localApplicationMigrationSourceIdentity`, and the compiler's
`/local-framework-schema` subpath, have the same preview/experimental status.
They serve version-matched first-party tooling, not application authoring, and
do not grant credential, connection, claim or migration authority. The workflow candidate/reproof bridges are absent from the package root. Their
explicit `@archimancy/compiler/local-workflow-qualification` subpath is
preview/experimental version-matched first-party issuer interoperability. It
exports only `compileApiLocalWorkflowQualificationCandidate` and
`reproveApiLocalWorkflowQualificationCandidate`; raw baseline/allocation helpers
remain private. An exact native Ready root is required; results are descriptive
completed bytes, not Ready, workflow launch, DEV or credential authority.
Reproof requires the exact same-root candidate and original writer inventory.
The subpath is an import boundary, not a JavaScript reachability sandbox: holders
can explicitly import it, so the actual issuer must still enforce claim,
selection, cancellation and close-join fences. Point observations are not launch
custody. No controller/authoring route or stable permission is added.
The focused `/local-query-qualification` subpath follows the same experimental
first-party boundary for prepare/reprove/joined-close. It reuses native private
input adoption, validates exact candidate/root provenance and retains an
independent historical baseline byte hold. Its captured selection callback must
come from the actual issuer. Prepared nominal workloads are not a compiler
execution, Ready/CAS receipt or permission to apply a process. Normal controllers
do not select this path; the owning API must join all users before compiler close.
Unrelated compiler APIs retain their existing classification. The bounded managed local
configuration does not qualify other provider sets or deployment profiles.

| Package | Use it for |
| --- | --- |
| `@archimancy/archimancy` | Full application authoring: models, resources, events, workflows, providers, HTTP, and TypeKro composition. |
| `@archimancy/core` | Dependency-light shared contracts used by packages and tooling. Most applications do not import it directly. Focused runtime consumers use `/canonical-json` for canonical bytes, `/approval` for operation approval policy and approval-required errors, or `/admission` for validated admission and redacted observation primitives without pulling the umbrella surface. `/canonical-json` and `/approval` are the only core modules a browser bundle may contain. |
| `@archimancy/sdk` | Focused Kubernetes operator and CRD authoring, including handler-safe imports. |
| `@archimancy/ai` | Provider-neutral logical models, agents, attempt records, usage, and AI contracts. |
| `@archimancy/ml` | Beta provider-neutral typed predictive models, content-addressed artifact provenance, receipts, and deterministic conformance execution. |
| `@archimancy/identity` | Provider-neutral identity, session, admission, OAuth, and recovery contracts. |
| `@archimancy/operations` | Typed operation catalog, roles, grants, receipts, revocation, and authority. |
| `@archimancy/dev` | Independent local development daemon, durable change journal, reviewed workspace mutation, revision-bound ApplicationPlan selection resolution, portal UI, coding-agent adapters, and version-matched skills. See the [authoring skill installation](#authoring-skill-installation) below. |
| `@archimancy/mcp` | MCP server (2026-07-28 stateless, 2025-11-25 compatible) with anonymous admission and discovery documents; external MCP client trust boundary. |

The umbrella root is the convenient pre-1.0 authoring entrypoint. Its documented common symbols—`app`, models,
events, workflows, provider tokens, configuration, and application-graph discovery—and the `/dns`, `/drizzle`,
`/dsl`, `/operator`, `/structured-generation`, and `/typekro` authoring subpaths are the reviewed 1.0 candidates.
Everything else exported by the umbrella remains explicitly experimental until it receives an individual
review or moves behind a focused package. First-party extension packages use the experimental
`/graph-extension-runtime`, `/managed-effect-runtime`, and
`/provider-extension-runtime` subpaths; application authors should not depend on those seams. No public
`/internal/*` entrypoint is part of the package contract.

## Web application integrations

| Package | Use it for |
| --- | --- |
| `@archimancy/client` | Browser-safe query, command, snapshot, resume, and transport clients. |
| `@archimancy/react` | Router-independent React providers and live query/mutation hooks. |
| `@archimancy/server` | Framework-neutral authenticated request scope, shared `admitFetchRequest` Web Fetch admission, and gateway integration. Its experimental `/local-native-operation-api` subpath is a version-matched first-party host bridge used by the independently published CLI, not an application-authoring contract; its persisted and runtime internals remain opaque. |
| `@archimancy/hono` | Thin Hono middleware adapter over `@archimancy/server` Web Fetch admission exposing typed `c.var.archimancy` admitted request context. |
| `@archimancy/vite` | Browser/server partitioning, graph discovery, and Vite build integration. |
| `@archimancy/tanstack-start` | Thin TanStack Start server and Vite adapters, including fail-closed generated-gateway hydration and `/-/healthz`. |
| `@archimancy/ai-tanstack` | TanStack AI tools, persistence, connection, and client adapters. |
| `@archimancy/operations-ui` | Optional redacted operational queries and React control-center surfaces, and the [operator surface](operator-mcp-surface.md) (`defineOperatorMcpSurface`: internal gateway, Admin MCP servers, operator roles). |

## Optional application modules

These modules provide reusable models and mechanics. Generated applications
still own their product vocabulary, policy, routes, and presentation.

| Package | Module boundary |
| --- | --- |
| `@archimancy/approvals` | Product-facing review queues and outcome observations over durable authority. |
| `@archimancy/artifacts` | Immutable artifact metadata, object references, and scoped queries. |
| `@archimancy/documents` | Mutable documents, revisions, comments, provenance, and generic queries. |
| `@archimancy/agents` | Application-owned agent profiles, versions, policies, and publication state. |
| `@archimancy/agent-control` | Runtime-neutral headless managed-agent control plane over generic `application.actor()` and `application.workflow()` with static-key/opt-out/PII guards, usage budgets, approval-signal pausing, and evaluation qualification gates. |
| `@archimancy/workspaces` | Multi-tenant OSS workspaces, memberships, invitations, atomic owner bootstrap, active-membership RLS guards, role grants, and data-lifecycle integration. |
| `@archimancy/knowledge` | Knowledge sources, verified objects, ingestion state, and indexing lifecycle. |
| `@archimancy/integrations` | Provider-neutral connection intent, scopes, and safe lifecycle state. |
| `@archimancy/billing` | Provider-neutral plans, subscriptions, checkout, portal, and entitlement models. |
| `@archimancy/notifications` | [Scoped transactional notification intent, restart-safe receipt recovery, redacted status, and local inspection](notification-delivery-recovery.md). |
| `@archimancy/code-agent` | Preview provider-neutral `codeAgent()` composition, harness/workspace/repository/process capability contracts, fenced local providers, and authenticated provider transport. OpenCode remains a replaceable adapter in `@archimancy/dev`. |
| `@archimancy/web-search` | Bounded provider-neutral web retrieval, deterministic local execution, and source provenance. |
| `@archimancy/conversations` | Conversations, messages, protocol runs, run events, memory, and TanStack persistence. |
| `@archimancy/data-lifecycle` | Provider-neutral lifecycle request state and progress vocabulary; applications own deletion policy. |
| `@archimancy/definitions` | Admitted metadata definitions: bounded JSON-only proposals, kind validation with exact typed references, generation-fenced admission, dependency order, and a neutrality check helper; products declare the kinds and persist the records. |
| `@archimancy/evals` | Versioned datasets, scorers, evaluation runs, cases, and results. |
| `@archimancy/usage` | Usage facts, cost, quotas, and entitlement accounting. |
| `@archimancy/search` | Provider-neutral search projection sources and PostgreSQL synchronization. |

## Provider and runtime adapters

Install only the providers selected by the application profile.

| Package | Boundary |
| --- | --- |
| `@archimancy/billing-stripe` | Server-only Stripe implementation of the billing capability. |
| `@archimancy/notifications-smtp` | Server-only SMTP implementation of notification delivery. |
| `@archimancy/webhook-schemes` | Server-only webhook ownership-verification and signature schemes (shared-secret HMAC, eBay Notification API, Amazon SNS) injected into typed webhook routes. |
| `@archimancy/web-search-searxng` | Optional SearXNG runtime and TypeKro-managed web-search provider. |
| `@archimancy/web-retrieval-http` | Server-only DNS-pinned, redirect-bounded public HTTP source retrieval with SSRF and response-size protection. |
| `@archimancy/browser` | Preview logical browser actors with fenced protocol leases and a named process host. |
| `@archimancy/browser-process` | Local Moli and Chromium bindings for request-gated development fixtures. |
| `@archimancy/research` | Append-only research evidence, citation provenance, artifact linkage, and maintained specialized research composition contracts. |
| `@archimancy/identity-ory` | Ory Kratos and Hydra identity/OAuth adapter. |
| `@archimancy/identity-postgres` | PostgreSQL persistence for identity admission and OAuth flows. |
| `@archimancy/runtime-s3` | S3-compatible object storage and signed object intents. |
| `@archimancy/runtime-hatchet` | Hatchet durable workflow execution. |
| `@archimancy/runtime-nats` | NATS JetStream event log and command consumers. |
| `@archimancy/runtime-kubernetes` | Kubernetes API runtime access for application workloads. |
| `@archimancy/runtime-postgres` | PostgreSQL model, command, stream, and projection runtime. |
| `@archimancy/runtime-agent-substrate` | Preview process actor runtime for a scoped Agent Substrate v1.0.0 Control and router binding. |
| `@archimancy/runtime-aws` | AWS runtime bindings for managed secrets, Kinesis delivery, EventBridge schedule admission, and S3/Glue/Athena lakehouse queries. |
| `@archimancy/runtime-celld` | celld-backed distributed durable actor admission, state, receipts, broadcasts, and alarms. |
| `@archimancy/runtime-rivet` | Preview RivetKit actor runtime (one Rivet actor per key behind the shared turn executor), and the event log and command processor behind `EventLog.rivet(...)`. |
| `@archimancy/runtime-satellite` | Preview embedded single-process runtime for satellites: a PGlite store, in-process executor, jobs, processors and the outbox tether to the hub. |
| `@archimancy/celld-operator` | Independently consumable Kubernetes `CelldFleet` CRD and Archimancy operator. The root exports contracts and rendering; `/typekro` installs the singleton control plane or a fleet; `/testing` exposes conformance fixtures. |
| `@archimancy/runtime-otel` | OpenTelemetry spans, correlated structured logs, bounded metrics, and OTLP export. |
| `@archimancy/runtime-duckdb` | DuckDB-backed local lakehouse snapshots and bounded query execution. |
| `@archimancy/runtime-opensearch` | OpenSearch projection, query, rebuild, and cutover runtime. |
| `@archimancy/runtime-ai` | Bounded server execution for agents, tools, attempts, and logical AI models. |

The S3 runtime's digest-bearing `head()` result is content-verified metadata,
not raw S3 HEAD metadata. It streams a conditional GET pinned to the observed
ETag, verifies the exact byte count and SHA-256, and rejects changed or
unverifiable objects. Immutable `put({ ifAbsent: true })` retries use the same
proof before adopting an existing object. Signed upload digest metadata is only
a declaration; completion must establish the stored bytes before issuing a
receipt. These operations require existing object-read authority and, for
encrypted objects, the provider's required decryption authority. The runtime
does not grant permissions or fall back to metadata-only trust. Verification
uses bounded memory but reads the object, so account for read latency and cost.

Generated publisher workers use the focused
`@archimancy/archimancy/lakehouse-runtime` subpath. It contains only portable
publication, immutable-manifest, cursor, and query execution contracts; normal
application source continues to declare publications from the main
`@archimancy/archimancy` authoring surface.

Generated actor hosts similarly use the focused
`@archimancy/archimancy/actor-runtime` subpath. The authoring surface stays on the
root package, while deployed request hosts do not inherit TypeKro or Kubernetes
compiler dependencies merely to execute actor protocol operations.

## Compiler, deployment, and tooling

These packages are public so tooling and custom integrations can compose them.
Normal applications usually reach them through the CLI.

| Package | Use it for |
| --- | --- |
| `@archimancy/cli` | Build, plan, deploy, status, destroy, operator authority, and Start commands. Its local command owns source watching, process-group reload, bounded child recovery, retained provider state, and lease-safe reset. |
| `@archimancy/compiler` | Application/operator discovery, lowering, artifacts, manifests, and WASM components. |
| `@archimancy/runtime-contract` | Canonical handler/runtime ABI schemas and generated WIT. |
| `@archimancy/runtime` | Interfaces for implementing a custom operator runtime. Its experimental `/postgres-schema` subpath provides driver-free, transaction-scoped runtime DDL serialization over an already owned connection; it grants no migration or provider authority. The preview [`/http-body` reader](gateway-request-body-limits.md) bounds UTF-8 Request bytes without owning JSON, admission, providers or deadlines. |
| `@archimancy/runtimes` | Configurable Local (`/local`) and AWS EKS (`/aws-eks`) runtime bundles, named immutable Release Trains, single-source environment parity (`defineEnvironments`), branded secret references, and copy-on-write database branching (`database.branch`). |
| `@archimancy/studio` | Local-first visual product workbench, dev-only Vite JSX source-location plugin (`/vite`), multi-pin DOM markup overlay (`/overlay`), polyglot multi-repo workspace registry, deliverable-gated autonomous agent orchestrator & Playwright per-pin visual proof capture (`/workbench`), live admission/startup telemetry loader & edit-diff streamer (`/telemetry`), and pre-built static Studio UI served under `@archimancy/dev`'s `/__studio` mount. |
| `@archimancy/biomancy` | Biomancy in-place member replacement for Local development workers; the default `memberReplacement` and `memberUpdate` for Local development. It depends on the published Biomancy core package `biomancy`. |
| `@archimancy/deployment-contract` | Portable application deployment-graph contracts. |
| `@archimancy/deployment-compiler` | Pure application-graph to deployment-graph lowering. |
| `@archimancy/deployment-typekro` | TypeKro deployment composition and output binding. |
| `@archimancy/deployment-provider-harbor` | Harbor resources for Alchemy deployment graphs. |
| `@archimancy/deployment-provider-kubernetes` | Kubernetes-specific Alchemy resources. |
| `@archimancy/deployment-provider-oci` | OCI build and artifact resources for Alchemy. |
| `@archimancy/deployment-alchemy` | Alchemy v2 deployment backend. |
| `@archimancy/typekro-adapter` | TypeKro integration for authored operators and operation targets. |
| `@archimancy/typetainer` | Dependency-light typed container image and build recipe utilities. |
| `@archimancy/testing` | Source-owned application journeys, public-admission local runners, ownership-safe fixture cleanup, provider conformance, local operator harnesses, and proxy recorders. It is a development/test dependency and is excluded from production application bundles. |

The `archimancy operator` bootstrap, revoke, and break-glass commands bind an
exact provider-verified issuer and subject. HTTP(S) issuer URLs use their
canonical URL form without a trailing slash, matching Ory session identities;
opaque issuer identifiers remain exact. The commands reject URL credentials,
queries, and fragments so an operator grant cannot silently target a different
identity from the admitted session.

`@archimancy/typekro-adapter` participates in authoring and compilation;
`@archimancy/deployment-typekro` binds the already-compiled deployment graph.
It consumes the focused
`@archimancy/deployment-compiler/runtime-access-parity` validator to prove that
TypeKro's materialized workloads exactly implement the canonical RBAC,
credential, and network envelope without importing the compiler umbrella.
`@archimancy/runtime-contract` defines the host ABI; `@archimancy/runtime` defines
TypeScript interfaces for alternate runtime implementations.

## Starts

| Package | Use it for |
| --- | --- |
| `@archimancy/start-agentic` | Maintained Agentic Start definition, profiles, generator overlay, and shared presentation controllers. |
| `create-archimancy` | `bun create archimancy` command that scaffolds a selected Start. |

## Choosing dependencies

- Find the feature in the [building-blocks lookup](../packages/dev/skills/archimancy-authoring-review/references/building-blocks.md#which-package-should-i-use) before choosing a package.
- Use `@archimancy/archimancy` for ordinary application authoring.
- Add only the application modules imported by your product.
- Add one provider/runtime implementation for each selected capability.
- Use browser-safe subpaths from `client`, `react`, identity, and integration
  packages in browser code; provider and deployment packages remain server or
  build-time dependencies.
- Use `@archimancy/sdk` rather than the umbrella inside minimal WASM handlers.

## Authoring skill installation

Run `bun run archimancy-skills install` from the consumer repository root after
installing its pinned `@archimancy/dev`. Run it again after changing the installed
package. The command copies the bundled skill into
`.claude/skills/archimancy-authoring-review` and adds the discovery link to the
repo's `AGENTS.md`. Commit these files to share the same guidance with agents
working on the repo. A skill directory with local changes requires resolving
those changes before updating. Tooling can call
`installArchimancyDevelopmentSkills()` from `@archimancy/dev/skills`.

For maintainers, edit `docs/building-blocks.json` and the package manifests,
then run `bun run generate:building-blocks`. Keep usage boundaries, evidence
links and extension points current with the package. Add reviewed, neutral
summaries from the Archimancy friction log to the matching packages and update
them when a finding is resolved. `bun run check:building-blocks` checks
publication coverage, manifest imports, source paths and generated output.
