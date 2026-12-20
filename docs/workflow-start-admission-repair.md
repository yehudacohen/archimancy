# Workflow start admission repair

Status: implementation in progress; no runtime acceptance yet. Base: `4e40b51d9d7945f59bebbea53f398b76acab8799`.

## Required contract

The accepted [operation authority contract](rfp-v07-operation-authority.md) makes
externally meaningful behavior authorizable through canonical typed operations.
The [workflow contract](workflows.md) preserves bounded execution principals and
separate child authority. A permission to start orchestration cannot grant the
original caller its child's service identity or effects.

Use the existing `Role.can(...)` and static/runtime authority machinery for an
authored workflow's callable and `.start` form. Both identify the same canonical
workflow start operation, including single-step workflows. Their authority facet
must share state: classifying one alias cannot leave the other with a conflicting
policy. Compiler-generated internal tasks remain distinct from public start.

## Verified missing seams

- `application-workflow-registration.ts` returns callable/start bindings without
  authorizable operation metadata. The new owner character regression reproduces
  the rejection for both orchestration and single-step lowering.
- Compiler `durableOperation` assigns private workflow transport
  `application-policy`, without authored start classification. Static authority
  currently rejects attaching grants to that classification.
- The generated gateway verifies the enclosing request admission and allowed
  workload/contract, then reduces `sourceAdmission.principal` to causal metadata
  before starting or reattaching a run. This is the last observed root gateway
  point retaining the original verified principal.
- Execution admission deliberately replaces that principal with bounded execution
  authority. Causal identity metadata cannot reconstruct the original caller's
  roles or prove current grants. Do not introduce such reconstruction.

The existing compiler comment treating private gateway access as sufficient policy
must be reconciled with explicit start permissions. Preserve internal entry points
under their actual compiler-owned authority; neither make every workflow public
nor silently use service authority to satisfy a human start restriction.

## Implementation obligations

1. Add the shared authorizable facet and graph/catalog projection using existing
   operation primitives. Cover callable/start alias consistency and single-step
   lowering without propagating public grants to the generated child.
2. Inventory direct exported invocation, HTTP, private gateway, generated child and
   schedule entry points. Enforce exact start authority before execution-identity
   transition at each applicable boundary. Reject missing verified admission.
3. At gateway admission, use the verified original principal, exact operation,
   input, transport, audience and current canonical authority. Check before both
   new provider start and replay attachment. Payload roles and causal metadata are
   never admission evidence. Preserve existing idempotency and retained run IDs.
4. Ensure authority storage/catalog dependencies exist even for a workflow with no
   model/provider effects. No undefined-authority bypass may become a successful
   invocation. Keep execution-principal admission separate from caller checks.
5. Verify denied, role-revoked, grant-revoked, authorized and child-isolation cases
   against executable maintained runtime paths. Test direct and HTTP entry points,
   including lost response/replay, without treating source-string inspection as
   invocation evidence. Preserve supported internal child/schedule behavior.
6. Run owner regressions, typecheck, generated compiler checks and required lint;
   update release/backlog records for the finished public contract. Hand off exact
   source before reviewed artifact adoption and consumer requalification.

The owner authoring tests now run in the ordinary vertical suite. Complete runtime
admission and original consumer qualification remain separate acceptance requirements.

## Authoring implementation checkpoint

The isolated implementation now decorates workflow/task callables with the existing
operation primitive and shares its closure-backed policy with `.start`. The fluent
builder replays the exact workflow authority into materialized graphs and invalidates
cached graphs when policy changes. Catalog start/run entries retain authored authority;
cancel/result and generated child permissions remain separate. Public TypeScript
bindings expose the same authority methods as other application operations.

Both character cases pass, including policy changes after initial materialization and
single-step child isolation. The existing workflow, static authority and operation
catalog suites pass 43 cases. These results do not prove gateway enforcement. Broader
compiler/type checks and the runtime repair remain open; no supplier adoption yet.

Runtime implementation must use the existing authority runtime's `authorize` for the
verified original principal, rather than `authorizeExecution` for a manufactured child.
Its catalog revision, trusted-context digest and admitted audience must match. The
original HTTP audience cannot be silently changed to a worker audience to make a check
pass. Current canonical role and grant state must be checked before start or reattach.
Workflows without model effects also need an actual authority dependency. These are
requirements for the next implementation slice, not properties proved by authoring tests.

## Gateway enforcement checkpoint

The generated private gateway now calls canonical `authorize` with its verified
source admission principal before causal reduction, provider start, or replay
attachment. Explicitly classified workflows select a canonical authority store
and receive its environment binding even with no model effects. The single-store
fallback now creates a deployment dependency on the database. Existing internal
application-policy paths remain separate. Missing or conflicting authority storage
fails compilation; no undefined authority fallback authorizes a classified start.

Emitted decision logic exercised against the maintained in-memory authority service
passes allowed/denied callers, original principal identity, payload/causal role
injection rejection, context/audience mismatch, and retained role/grant revocation.
These tests do not validate gateway signatures, database-backed authority, actual
provider execution or restart. Classified authored invocation now rejects the raw provider fallback when no managed
runtime resolver exists; caller credentials alone cannot start it. Allowed invocation
through a real managed runtime and all follow-up operations still need qualification. This source is unadopted and is not a completed authority repair.

## Supported caller policy and remaining qualification

```ts
const publish = application.workflow('publication.request.v1', {
  input: type({ requestId: 'string', entryId: 'string' }),
  output: type({ accepted: 'boolean' }),
}, async input => preparePublication(input));
const Publisher = application.role('publisher');
Publisher.can(publish); // publish.start shares this exact permission state.
```

The generated root gateway checks the original admitted caller using current
canonical role/grant records before both start and reattachment. Authority policies
on child execution remain separate. Explicitly classified direct callable/run/start
invocation cannot fall back to raw engine credentials; generated managed runtimes
provide the supported execution boundary. Scheduling and follow-up methods also
cannot use that raw fallback. This guard is not itself proof that every managed
runtime implements the required action-specific authorization.

The HTTP generated workflow handle currently lacks `attach`, and its run result/
cancel requests authenticate the workload and sealed run reference without a fresh
original-caller admission. Follow-up owner scope, current authority, typed signal
actions, child/schedule semantics, idempotency-input conflict, real process restart,
maintained source integration and exact packed-consumer qualification remain open.
Do not infer completion of those obligations from start-policy or emitted-function
tests. The publication fixture requires an atomic `Entry.edit` revision check,
exact review lineage and preservation of the original publication causal owner.
