# Workload database connection admission

Status: source implementation and focused validation in progress. This contract extends the selected-provider
[connection map](provider-connection-mapping.md); it does not authorize execution.
The [runtime access RFP](rfp-v08-inferred-runtime-access.md) governs per-execution
requirements, deliberate workload unions, artifact identity and Secret isolation.

## Existing boundaries

`ApplicationRuntimeArtifact` in `deployment-contract/src/runtime-artifact.ts`
records `executionNodeIds`, the executable semantic members co-located in an
artifact. `ApplicationArtifactRequirement` in `deployment-compiler/src/types.ts`
preserves that membership for deployment planning. Runtime-access workload
placements separately associate workload identity, artifact IDs and execution
members. These are the existing authorities to reuse, not a new assembly selector.

Database consumers cannot simply be inserted into execution membership. For
example, `typeKroExecutionNodeReferences` in the compiler pipeline places query
and subscription children into a gateway artifact; their referenced models are
data dependencies. HTTP and workflow admission can also consume a model-backed
authority store. The existing compiler function
`applicationHttpDatabaseModels` selects those HTTP dependencies and must remain
the source of that selection. A provider edge alone does not identify which model
connection or environment variable the generated source consumes.

## Required implementation

Preserve explicit compiler-owned database consumer membership on the existing
runtime artifact contract and through bundle/deployment artifact serialization.
Emit this metadata from the same resolved consumer/model collections used to
emit runtime source. Do not infer membership from an environment name, a shared
provider, or the complete application model inventory. Do not reinterpret database
membership as execution membership or add grants as a side effect.

The pure grouping boundary must validate the graph and selected provider map,
exact artifact identity/digest, workload placement and declared database consumer
membership. Reject unknown, missing, duplicate or foreign members and ambiguous
artifact/workload assignments. Retain each consumer's own provider binding and
selected implementation/configuration/runtime-adapter correspondence. Explicit
co-location can produce one physical environment assignment only when every
consumer requesting that name agrees on its selected connection identity.
Different assignments to the same name must fail before any endpoint or Secret
projection. Names already reserved for artifact endpoints or framework credentials
must also be rejected.

Outputs must remain deterministic and immutable, contain no credential or endpoint
bytes, and retain the contributing consumers rather than reducing them to an
unattributed provider union. Runtime access requirements remain per execution;
physical sharing is not an authorization grant. Operational admission, readiness,
lease validation, endpoint/credential resolution and dispatch remain execution-owned.

## Qualification still required

- Real compiler artifact membership for model-backed HTTP, queries/streams,
  processors and workflows, including authority-store dependencies.
- Serialization preserving exact membership and digest association.
- Missing/duplicate/foreign consumers, artifact references and workload identities.
- Conflicting environment assignments, including endpoint/framework-credential names.
- Deliberately shared connections retaining distinct consumer correspondence.
- Reordered input determinism, immutable outputs and no private data in output.
- Exact packed public boundary verification and combined starter execution.

This document records the current source audit and required implementation. It is
not evidence that grouping, projection, or any A0–A7 acceptance gate is complete.


## Implemented API and limits

`applicationImplementationWorkloadConnections({ graph, plan, artifacts, placements })`
uses `ApplicationRuntimeArtifact.databaseConsumerNodeIds` and the existing runtime
access workload placement contract. Each placement must declare `environmentScopes`
with exact artifact membership. Every supplied artifact belongs to one workload
and one environment group. Shared workload access does not imply a shared process:
separate containers may reuse an environment name, while co-located code in one
process must agree on its selected implementation, configuration digest and runtime
adapter. Output retains the workload, environment group, artifact digest and each
semantic consumer/binding.

Model/query/stream, stream-processor and schedule-state connections use their
explicit graph references. Schedule control uses its maintained
`ARCHIMANCY_SCHEDULE_DATABASE_URL` slot. Compiler-owned synthetic artifacts require
explicit known execution membership. Unknown artifact database membership is an
error; an explicit empty list means the compiler found no public database consumers.
The grouping function does not invent environment groups for old placements.

HTTP, processor, reactive, workflow, agent, job and MCP emitters preserve the
consumer collections selected by their source-generation contracts. Host identity
selection returns its model membership alongside the existing environment choice;
host schedule metadata retains schedule references. Local artifact decoding checks
membership shape and source digest; portable artifact serialization retains the
membership in its configuration identity. Source digests alone do not attest that
arbitrary caller-supplied metadata describes executable code: inputs must come from
the reviewed compiler and be bound by execution admission.

The map covers public semantic database consumers. Job results, workflow-engine
storage and other private provider internals remain provider-owned. Execution must
also reject collisions with those private projections and bind the full artifact,
placement and connection metadata before supplying credentials. Operational lease,
readiness, source/membership attestation, access grants, CLI dispatch and retained
state migration are not implemented by this helper. Unsupported/legacy artifacts
without explicit metadata fail closed; this is not blanket emitter qualification.

Focused regressions cover correspondence, shared/isolated environment groups,
malformed membership, real local decoder and portable serialization, HTTP,
processor, workflow, reactive, schedule, identity, job and MCP emission boundaries.
Full package/consumer integration and all A0–A7 gates remain open.

## Qualification checkpoint

The grouping/mapper/artifact/decoder and related compiler regressions passed 71
tests across eight files. The public export package build, public inventory check,
module boundaries, documentation consistency and changed-file lint also passed.
These are source checks, not packed consumer or execution acceptance.

The agent emitter audit additionally reproduced lost local-tool database membership
when another state model preceded the transactional model. The emitter now retains
local primary/participant models and the selected conversation model; the actual
emitted local-tool regression passes. Its remote operation/query dependencies are
not converted into direct database consumers.

The broader immutable agent workload test still fails its existing size bound:
2,213,929 bytes against a 2,210,000-byte limit. The budget has not been increased;
the unchanged 0810c026 agent emitter and test reproduce the exact same size with
the current dependency graph. This isolates the failure from the agent metadata
change, but does not establish the underlying dependency cause or close the budget
regression. Exact
packed consumption, integration-owner adoption and the combined starter remain
outstanding. No A0–A7 acceptance gate is closed by this checkpoint.


The follow-up CLI decoder regression preserves explicit `executionNodeIds: []`
without inventing membership when the field is absent. A second regression emits
an actual HTTP worker, passes its source digest and database metadata through the
real decoder, and groups the resulting artifact against its selected provider.
Replacing the emitted bytes makes decoding fail. That test assembles the bundle
record explicitly to isolate this boundary; it does not replace full pipeline or
live application qualification.

Deployment artifact emission also preserves explicit empty execution membership.
Its regression distinguishes an absent field from an explicit empty list in the
actual compiled artifact node; the full 48-test deployment compiler file passes.
