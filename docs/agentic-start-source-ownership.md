# Agentic Start source ownership

**Status:** normative for the v0.9 generated product

Agentic Start does not minimize generated source for its own sake. It keeps the
code a product builder is expected to understand and change, and packages the
mechanism that would otherwise be copied unchanged into unrelated products.

The decision test is:

1. Does the code express this product's nouns, policy, brand, journey, or
   provider choice? It belongs in generated application source.
2. Does the code implement a provider-neutral protocol, persistence adapter,
   generic query, lifecycle state machine, or infrastructure/runtime contract?
   It belongs in a maintained package.
3. Would moving it hide an important product decision behind a magical default?
   It stays generated even when a package could technically contain it.

## Modules

A generated application carries only the Agentic Start modules it selected.
The default is a lean shell: the TanStack Start scaffold, the Start profiles,
an empty schema and no feature routes or packages. The full product and
research applications stay available as complete examples (`--example`).

The selection is metadata, the `modules` list in the tracked
`.archimancy-start.json` (lineage `v1alpha3`). `--module <id>` at creation only
writes that list. The catalog in `packages/start-agentic/src/start-modules.ts`
declares what each module contributes: its source under
`templates/modules/<id>/`, the named exports re-exported from
`src/application.ts`, its schema exports and the tables and types it owns,
navigation entries, prerequisites and package entries. `src/application.ts`,
`src/database-schema.ts` and `src/navigation.ts` are rendered from the
selection, so an unselected module adds no import, route, table, package or
graph node. They re-export the application-owned `src/product.ts`,
`src/product-schema.ts` and `src/product-navigation.ts`, so the application's
own code never conflicts with a module change. Unknown ids, duplicates, missing prerequisites and two owners of
one path are refused before anything is written.

To change the selection, edit `modules` and run `archimancy start update
--check`, then `--apply`. The update uses the existing three-way ownership
check: an application edit to a file the change would replace or delete is a
conflict, and nothing is written. Adding a module installs its packages and
generates its forward Drizzle migration. Removing a module deletes its
unchanged source, routes and tests. If it owns tables, its schema file, schema
export and package entry stay (`retainedModules`) and no drop is generated,
until `dataDispositions.<id>` records an approved disposition
(`verified-empty` or `archived` with the archive named, plus `approvedBy` and
`approvedAt`). Then the update removes the schema and generates the drop. A
`verified-empty` disposition first adds a guard migration that fails while any
of the module's tables holds a row. The lineage is written last, so a failed
install or migration step leaves the change pending and a rerun completes it
without a second guard. Re-adding a dropped module is a new forward migration.

## Migration authoring

`agenticProfilesWith({ migrations })` and the Starter profile options reuse
`ApplicationDatabaseBindOptions['migrations']`. They accept the ordinary SQL
path or the typed `{ path, digest?, afterFramework?: { path, digest? } }`
declaration and forward it unchanged to the selected database binding.
Application-owned conversion SQL and identity mappings stay in application
source. The maintained compiler, migration history and executor retain their
existing authority; a declaration does not grant migration effects or prove
nonempty retained conversion.

## Workspace usage budget participants

The generated budget reserve and settle callbacks require every declared model
participant before reading policy or changing a reservation. A missing client is
an error; it is distinct from an absent policy row, which retains the existing
unlimited-policy behavior. Ledger creation or patching must finish successfully
before the reservation becomes active or terminal. Failed ledger writes leave
that reservation transition unapplied within the owning model transaction.

This is generated application policy using existing transaction participants.
It adds no private SQL bridge, participant authority, or transaction API. Callback
regressions with inert participant clients do not qualify database isolation or
prove that a framework deployment ever omitted an admitted participant.

## Local notification provider selection

`agenticProfilesWith({ localProviders })` accepts optional
`localProviders.notifications`. Supply the existing transactional delivery
adapter, such as `SmtpNotificationDelivery.fromSecret(...)`, rather than adding a
second profile-fragment binding for `NotificationDelivery.named('transactional')`.
The Start profile binds it once. An already-declared implementation preserves its
provider identity, runtime adapter, lifecycle, configuration and explicit name.
Omission keeps inspectable local delivery; other profiles are unchanged.
The application owns its provider choice and Secret reference. The framework does
not read a credential during authoring or report a queued notification as delivered.

## Local actor, telemetry, object store and identity selection

`agenticProfilesWith({ localProviders })` also accepts optional
`localProviders.actorRuntime` (an `ActorRuntime` implementation such as
`ActorRuntime.local()`), `localProviders.observability` (the value
`Observability.local()` returns) and `localProviders.objects`. Each replaces the
Local default before the Start pack binds the slot, so no second binding is
declared and a profile fragment still cannot rebind a bound slot. The
Observability value is wrapped as an application-lifecycle implementation with
no deployment contributor.

The Local defaults are services Local runs: `AgenticStarter.localActorRuntime`
(an owned Rivet engine that the default Rivet workflow engine joins),
`Observability.local()`, and `AgenticStarter.localObjects` (one local S3 service
with a generated credential). The Starter's cluster-shaped store and Celld are
not defaults on Local, because Local cannot run them.

`localProviders.identity` may be `AgenticStarter.localIdentity({ identitySchema })`,
an Ory stack (Kratos and Hydra) the application owns on Local. A generated MCP
server admits agents through its Hydra. An identity whose declaration has a
deployment contributor keeps its provider, lifecycle and contributor, and is
declared once as the qualified primary role. An external identity keeps its
captured callback root as before. The Starter, Developer, Dedicated and External
profiles are unchanged.

## Developer actor provider selection

The maintained assembly accepts `developerActorRuntime(context, { stateStore })`
in `agenticProfilesWith(...)`. Return an ordinary typed `ActorRuntime`
implementation; the supplied store is the existing Developer object-store
selection. This is a provider override within that profile, not a second
assembly or an installation-spec selector. Other profiles keep their defaults.

For an existing Celld installation, use the current `CelldOperator.external(...)`
dependency in `ActorRuntime.celld(...)`:

```ts
application.include(agenticProfilesWith({
  developerActorRuntime: (context, { stateStore }) =>
    ActorRuntime.celld({
      namespace: context.namespace,
      stateStore,
      cluster,
      operator: existingOperator,
      replicas: 1,
    }),
}));
```

`cluster` and `existingOperator` are explicit public connection declarations.
The operator reference must use the observed CRD/Deployment UIDs, image,
replicas and service account. Immutable image syntax accepts either
`repository@sha256:<64 lowercase hex>` or the exact observed
`sha256:<64 lowercase hex>` form. Never invent a repository prefix to make an
observed digest-only identity pass. Mutable tags and malformed digests are
rejected. The existing Alchemy prerequisite rechecks the selected connection,
UIDs, image and current-generation readiness; it does not adopt, replace or
delete that external installation. An invalid override is an error, not a
fallback to installing the default operator.

## Ownership matrix

| Surface | Generated application owns | Maintained packages own |
| --- | --- | --- |
| Documents | document domain, review/publication policy, screens | canonical document tables and generic queries |
| Conversations | assistant journey, prompts, tool catalog, conversation screens | TanStack persistence adapter, AG-UI transport, canonical transcript/run storage, authority |
| Inbox and reviews | product decision types, reviewer policy, inbox UX | durable signals, approval receipts, workflow execution |
| Agents | profile contributions, instructions, tools, builder journey | version/query contracts and deterministic execution/evaluation mechanisms |
| Knowledge | source types, ingestion policy, grounding UX | canonical source/chunk models and generic queries |
| Evaluations | datasets, scorers, release criteria, comparison UX | evaluation records, query helpers, deterministic runtime checks |
| Integrations | offered connections, requested scopes, operator/member UX | provider-neutral connection intent and operational health reduction |
| Billing | plans, prices, entitlements, authorization, route composition, screens | provider capability, Stripe adapter, canonical billing models, wire contracts |
| Library/artifacts | Library terminology, provenance presentation, routes | artifact metadata, scoped artifact queries, transfer-safe naming/object intents |
| Data lifecycle | application targets, blockers, consequences, retention policy | lifecycle request model and generic progress vocabulary |
| Shell | information architecture, brand, role navigation, product layout | shadcn/Radix/TanStack dependencies only; no universal shell abstraction |

## Conversation compatibility boundary

`@tanstack/ai-persistence` is the authoritative chat transcript and protocol-run
lifecycle. `@archimancy/conversations` adapts the canonical, principal-scoped
Archimancy store to TanStack's `MessageStore` and `RunStore`. The gateway admits
both streaming POSTs and read-only hydration GETs, signs the exact agent/thread
binding, and never treats a browser-supplied thread ID as ownership proof.

Generated conversation UI uses `persistence: true`. It must not reconstruct a
second transcript from application queries or reconcile that copy with
`useChat.setMessages()`.

## Guardrail

`scripts/check-agentic-start-source-budget.mjs` checks both size and semantic
ownership. It rejects restored local billing contracts, lifecycle schemas,
manual transcript reconstruction, or artifact queries that bypass maintained
modules. A generated file may exceed a size target only when the exception names
the application-specific policy or experience that requires it.

The v0.9 review baseline is 57 application-behavior files and 7,650 nonblank
application-owned lines. The increase from the v0.7 baseline is attributable to
new product-owned budgets, administration, specialist-agent, lifecycle, and
workspace policy—not copied runtime machinery. Category and per-file ceilings
are exact review tripwires; increasing one requires updating this ownership
analysis and recording a specific exception where a file crosses the ordinary
500-line ceiling.
