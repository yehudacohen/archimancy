# Verified workflow delivery scope

Generated managed workflow gateways authenticate the originating caller before
provider dispatch. A workflow child subsequently executes as its declared service
identity. The service must retain the admitted owner scope without acquiring the
human caller's roles. Previously, the execution carried owner metadata while the
query service principal was constructed with an empty context.

## Delivery boundary

The compiler now creates an internal delivery proof using the maintained Node
purpose-separated keyed-digest and constant-time comparison primitives. The proof
binds application, destination contract, canonical input digest, original dispatch
key (including absence), trusted context and causal identity. The provider adapter
carries it in the canonical workflow input and additional metadata through an
internal symbol; it is not an application input field or an authorization grant.

The generated receiver verifies the proof before constructing a service principal,
executing application code or deriving query authority. Context-bearing deliveries
without a valid proof fail closed. Verified metadata is tracked by object identity;
copying an arbitrary metadata map cannot mark it verified. Parsed context is deeply
frozen before it is exposed to application execution or inherited by a child.

The canonical input carrier controls authority metadata, including absent fields.
Provider-inherited parent keys cannot silently turn an unkeyed child into a keyed
one. Generated child dispatch signs the child's own input/contract/key and carries
causal identity in the canonical input, so it does not rely on provider metadata
inheritance. Child options cannot replace inherited owner context or causal identity.

## Service query admission

After delivery verification, canonical task service-principal construction receives
the exact verified context values. It retains the authored service identity and
service roles, binds current catalog/authority revisions, and computes context
integrity with the worker key. The existing query adapter then signs the service
admission for its query audience. No human roles are copied and no new query grant
is created. Query policy and database owner/tenant isolation must still authorize
that service and scope independently.

Plain or metadata-free legacy deliveries can retain their existing unscoped behavior;
they cannot inherit an owner merely from input. A query requiring owner scope must
reject missing scope. Legacy deliveries carrying unsigned context/causal attribution
are rejected and require explicit reconciliation from original authoritative
admission evidence. Do not infer scope from the retrying caller, overwrite history,
or use a replacement run to bypass this restriction. Key rotation and legacy
migration need a reviewed compatibility path before adopting this change into an
existing retained environment.

## Verification boundary

The compiler regression executes emitted delivery verification and canonical
admission code, then uses the maintained query signer/verifier with controlled
transport. It checks scope and identity preservation, independent context keys,
tampered payload/owner/digest/contract/key/proof, missing proof, attempts to bypass
verification, child overrides, immutable context and provider parent-key inheritance.
This is not a real Hatchet/query/PostgreSQL campaign. Current service grants,
revocation, owner isolation under RLS and retained retries must pass on the exact
packed services before downstream acceptance. A valid delivery proof does not
establish safe replay of failed or economically consequential work.

## Native model helpers retain verified delivery metadata

Generated native model read and edit scopes receive the exact `delivery.metadata`
object already verified by `workflowDelivery` at task entry. That object is a frozen
merge of transport and provider metadata, branded by verification. The provider's
raw `additionalMetadata()` object is not that verified object, even if it has equal
fields or is returned with stable object identity. Helpers must not re-read it to
recover scope after task admission or a durable wait.

Both read-only and transactional generated call sites pass the verified carrier to
`metadata(context, 'task', transportedMetadata)`. The integrity guard remains intact:
cloned/unverified authority-bearing metadata is rejected before native reads/edits.
Task invocation identity, retry attempt, original trusted scope and current execution
principal continue through the existing command context; no authority is rebuilt from
raw provider fields. This fixes execution of an admitted task, not recovery of an
already failed run or permission to replay a resolved signal.

The generated-native regression verifies real signed delivery decoding, hostile raw
provider metadata, no additional provider metadata reads, preserved step/attempt and
scope, and rejection of copied carriers. Actual resumed publication and maintained
source/downstream qualification remain separately recorded by their owners.

## Verified service-to-destination dispatch

A committed-event processor may need to dispatch into an owner scope different
from the public or third-party scope that produced the event. It must not copy a
workspace identifier from the event or workflow input into trusted context.
`context.admitDestinationScope(request, verify)` is the narrow managed boundary
for this case. The compiler permits the call only when the processor captures a
bounded query, declares a durable workflow target, and resolves exactly one
service identity whose static grants cover every inferred operation.

The request names a stable retained relationship and revision, its destination,
an application policy identity and revision, and the exact destination trusted
context. The framework supplies the verifier with immutable service identity,
committed event cause and replay key; application code owns the relationship and
policy check. A false result, missing service grant, stale execution, reserved
context key, changed canonical authority revision or incomplete relationship
fails closed. The resulting authority is
an opaque process-local token held in a private `WeakMap`. A token minted by a
different dispatcher, a plain object, caller metadata, workflow input, or a child
option cannot establish scope.

Dispatch resolves that token to a canonical trusted-context digest and adds the
relationship/policy/cause/replay digest to workflow idempotency. The existing
delivery signer binds destination scope, causal publisher, contract, input and
dispatch identity before Hatchet transport. The receiver still executes as its
declared service identity; owner scope and the original causal principal remain
separate. Downstream queries and writes enter the ordinary required-context
PostgreSQL transaction, so existing `SET LOCAL`, forced RLS and retained-policy
verification remain the enforcement path. There is no bypass role or global
private-row scan.

Neutral regressions cover two destination scopes from one committed cause,
stale/revoked policy, absent service authority, expired admission, reserved
context, immutable capture, foreign-token rejection, signed receiver acceptance,
and compiler rejection without a bounded relationship query or exact service
grant. Admission is an inferred graph capability over Acorn syntax trees of the
serialized callback and its executable helper closure. The compiler also parses
the serialized handler unconditionally before inspecting any optional bundled
dependency closure. Direct calls, dot or bracket assignment aliases,
multi-property/default/assignment-pattern destructuring and local imported
helpers share those checks; unrelated workflow processors do not receive the
method. Retained installation migration, exact package consumption and the
downstream separate-service restart journey remain release gates.
