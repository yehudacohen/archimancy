# Provider-native migration artifact lowering

Status: compiler/artifact lowering and selected managed-PostgreSQL executor source
are maintained; original consumer compilation and real-service qualification remain
open. This document grants no migration or private-data authority. A fresh database
cannot prove historical retained migration, but historical retained-state adoption
is not a prerequisite for a fresh development launch.

## Current maintained implementation

The shared script generation, selected provider-native emission, versioned
PostgreSQL artifact validation and pipeline bundle projection described below
are already implemented. Reuse them rather than rebuilding this proposal.
`packages/compiler/test/provider-native-migration.vertical.test.ts` covers exact
provider/source/phase correspondence and preserves existing Kubernetes script
history semantics. The actual
`packages/cli/test/local-provider-pipeline-membership.vertical.test.ts` compiles
the local authored profile, checks its emitted provider-native artifact and
decodes the real bundle through the existing local migration reader.

Ordinary declarations use v1alpha1; optional `migrations.afterFramework` uses the
explicit v1alpha2 phase contract through the same loader/history/executor. The
test fixture's generated SQL and selected provider correspondence are compile
evidence, not an admitted native provider effect or retained conversion. The
API-owned operation, complete local Alchemy graph, private connection/credential
projection and source-fence/activation requirements remain necessary.

The source audit and extraction plan below are historical design context.

### Genuine Drizzle journals and ordered supplemental SQL

Journal-backed declarations use the selected provider artifact even when the
database is managed on Kubernetes. The artifact carries the exact selected
connection Secret projection; it does not emit an ordinary psql migration Job.
The existing deployment executor accepts v1alpha5 journal history and v1alpha6
mixed journal/supplemental history. Application authors keep their original
migration declaration and journal unchanged.

For v1alpha6, each Drizzle invocation receives a private temporary snapshot of
the exact next journal prefix. Original entry indices, timestamps, tags and
breakpoint settings are preserved, including sparse indices. Supplemental SQL
executes at its declared position between those prefixes. The executor checks
current source, connection and lease authority before effects, reobserves durable
history afterward, and converges the complete phase sequence in one deployment
call. An unchanged observed phase fails; an unknown effect stops immediately
without automatic replay or entry into a later phase.

The production backend still has a v1alpha6 refusal before constructing its
selected migration binding. The enhanced executor source does not override that
gate: ordered-source production activation remains open. Complete execution holds
the first connection UID, version and canonical URI across phases; rotation stops
before opening another database. Original and cleanup failures remain observable.

The source regressions cover native and managed compiler lowering, credential
projection, sparse-prefix fidelity, multiple consecutive supplements, unchanged
replay, missing durable progress and an unknown supplemental outcome. These are
source-level controls, not evidence of an installed consumer or running database.

## Reproduced blocker

`packages/cli/test/local-provider-pipeline-membership.character.test.ts` compiles a
small native model and HTTP application with committed SQL, an explicit local
PostgreSQL binding and a selected assembly profile. The full pipeline fails with
“Kubernetes migration Job requires an admitted Kubernetes connection projection.”
The fixture is a roadmap promise and intentionally remains red until fixed. It
must not be changed to Kubernetes or stripped of migrations to pass.

## Source trace

- `compiler/src/pipeline/index.ts` selects the implementation graph before calling
  `emitGeneratedApplicationMigrations`, but that call has no provider-neutral output
  stage. Its bundle projection also unconditionally requires a container.
- `compiler/src/application-migrations/index.ts` validates committed migration
  sources, then asserts a Kubernetes connection before building source groups.
  It combines portable PostgreSQL script generation with OCI/Job distribution.
  Its execution digest includes the Kubernetes image, command and connection
  projection; its receipt name is also embedded in the resulting script.
- The same module's `psqlMigrationScript` and `transaction-phases.ts` preserve
  advisory locking, source/history checks, framework migrations and explicit
  Drizzle enum-addition transaction boundaries. The output contains psql commands;
  it is not a SQL string that can simply be passed to a JavaScript SQL driver.
- `deployment-contract/src/types.ts` already admits migration artifacts, but has
  no complete typed provider-native script execution contract at that boundary.
- `cli/src/local-migration-artifacts.ts` already verifies source bytes, resolved
  build-root containment and provider correspondence. Its output feeds legacy
  local-supervisor migration dispatch; reuse the invariants, not that assembly
  selector as the new canonical execution route.
- `deployment-alchemy/src/local-postgres-bootstrap.ts` creates the initial
  restricted role only on fresh volumes. It is not an application migration
  executor and must not be repurposed to bypass retained migrations.

## Proposed changes for owner review

1. Split migration source collection/script generation from distribution within
   the existing compiler module. Produce a deterministic PostgreSQL/psql artifact
   with an explicit semantic database authority, contributing model membership,
   source/framework/content digests and exact executable-byte digest. Reject
   missing or changed sources as today. Preserve history keys and lock scope;
   do not silently change existing receipt semantics when changing distribution.
2. Keep OCI/Job lowering as a concrete Kubernetes provider adapter consuming the
   same artifact. Move the Kubernetes connection assertion into that adapter.
   Select distribution through the already resolved implementation/contributor,
   never a new executionTarget branch or inferred environment.
3. Make pipeline manifest and portable deployment-artifact projection represent
   the script artifact independently of an optional provider distribution. Carry
   exact selected provider/implementation/configuration correspondence through
   existing plan bindings. Update artifact contracts and validators together;
   making container optional without adding the script contract is insufficient.
4. Have the concrete PostgreSQL provider consume the verified script under the
   existing admitted effect protocol. The owner must supply migration authority,
   current plan/lease admission, private connection projection, exact artifact
   bytes and a psql-capable execution environment. Application restricted-role
   readiness is not permission to run schema migrations. Preserve per-database
   ordering and retained operation identity; no new caller-owned bootstrap.
5. Run the full pipeline fixture green without changing its local binding. Then
   prove exact packed script verification and real owned PostgreSQL execution:
   initial migration, unchanged replay, edited-source denial, enum preparation,
   interruption/recovery, failure rollback and framework policy installation.
   Retained-state adoption remains a separate mandatory journey.

## Ownership and boundaries

This proposal does not deliver a runtime method, dispatch a migration, or make the
starter ready. The integration owner must agree the concrete provider execution
seam and source ownership before implementation. Compiler extraction and artifact
contract work can then proceed independently of private credential/lease handling.
Existing migration regressions must remain valid; report incompatible history or
receipt changes explicitly rather than manufacturing a new empty environment.


## Compatibility evidence required before extraction

| Invariant | Existing source/test evidence | Extraction requirement |
| --- | --- | --- |
| Source identity | `applicationMigrationSources`, source key/digest history | Keep relative keys and source hash algorithm stable; changed partially applied source must reject. |
| Content versus execution | `contentDigest`, `executionDigest`, final `sqlDigest` in current emitter | Keep content independent of distribution; execution and byte identity remain explicit. Current Job name is embedded in receipt SQL, so neutral receipt naming needs a reviewed compatibility decision. |
| Transaction semantics | `migration-transaction-phases.vertical.test.ts`, `application-migrations-postgres.e2e.test.ts` | Preserve explicit Drizzle enum preparation commits, unchanged resume and edited partial-history rejection; do not split arbitrary SQL on semicolons. |
| Framework schema/policy | `frameworkMigrationSql`, `application-migrations.vertical.test.ts` | Preserve authority, inbox/outbox, commit frontier and RLS statements and their ordering. |
| Physical correspondence | Existing physical-database Job identity regression | Bind selected implementation/configuration and semantic database authority separately; profile replacement cannot reuse a stale execution identity. |
| Input byte containment | `local-migration-artifacts.vertical.test.ts` | Retain realpath containment, exact SQL digest and changed-byte/symlink rejection in the canonical admission boundary. |
| Actual execution | `local-migration-postgres.e2e.test.ts` | Existing owned-local execution is intermediate evidence; reprove through the concrete provider's canonical admitted method. |

The current source grouping includes connection kind, provider identity (or legacy
cluster), authority and migration path, and rejects multiple semantic provider IDs
within a group. Shared aliases resolving to one physical implementation require an
explicit grouping decision; simply erasing their identity would lose provenance.
A provider-neutral compiler should retain all origins and reject incompatible
source sets until sharing semantics are agreed.

## Versioned artifact draft

`deployment-contract/src/postgres-migration-artifact.ts` defines the draft
`archimancy.postgresMigration/v1alpha1` record. It binds application, semantic database
provider/authority, selected implementation/configuration/runtime adapter, model
consumers, ordered source key/digest entries, history lock scope/receipt name and
fixed psql execution policy. The source path remains outside the record.

Digest definitions for this version:

- Source digest remains SHA-256 of UTF-8 `application`, NUL, relative history key,
  NUL and original SQL text. Preserve current source traversal/execution order.
- Framework digest remains SHA-256 of UTF-8 `framework`, NUL and exact framework SQL.
- Content digest remains SHA-256 of the existing JSON serialization of ordered
  application key/digest entries and framework digest. Do not replace it with a
  differently canonicalized history hash during extraction.
- SQL digest is SHA-256 of exact emitted UTF-8 psql script bytes, including receipt
  name and control commands.
- Full contract digest uses the existing canonical JSON v1 deployment-value digest
  over the complete versioned record, preserving array order. It binds execution
  policy and implementation/configuration even when SQL bytes are unchanged.

Draft contract checks and the extracted shared script module are implemented in
this worktree; provider-selected emission, public export/inventory, bundle
projection and native execution integration are not yet delivered. The unchanged
migration/compiler/decoder baseline plus contract tests currently pass 13 tests
across four files. This is not a green full pipeline or retained migration proof.


## Emission checkpoint

Provider-backed model runtimes now require their selected implementation plan and
emit the versioned script contract without OCI/Job distribution. The pipeline
preserves that contract and its digest, and portable deployment artifact lowering
validates provider/content/byte correspondence. The legacy Kubernetes projection
still generates its existing container and Job. A regression compares both script
outputs byte-for-byte after replacing only the diagnostic receipt names; content
digests remain equal. A portable artifact round trip rejects a changed full digest.

The unchanged local pipeline fixture now passes migration emission and fails later
at the command processor's Kubernetes connection projection. This is progress past
the original blocker, not full pipeline success. Public artifact qualification,
combined integration and concrete provider execution remain open.


Compiler bundle projection now rechecks the contract's model consumers, semantic
provider/authority and selected implementation/configuration/runtime adapter against
the resolved plan through the existing connection mapper. Recomputing a full digest
after substituting a foreign implementation does not pass this check. The source
path is a locator only; the concrete execution admission still must resolve its
real path and verify bytes against `sqlDigest` before running psql.
