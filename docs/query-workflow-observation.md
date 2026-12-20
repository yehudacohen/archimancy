# Local query workflow observation preparation

The approved feature is a one-shot GET-only observation through the selected
workflow binding. A query uses its own issued workload credential, its exact
compiler-bound query operation/version/catalog and target workflow, current
end-user/context equality and both query and workflow authorization. Signed run
references are verified by the receiver. Dispatch, recovery, lookup, cancellation
and subscriptions are outside this read delegation. The invocation deadline and
finally retirement must fence every facade access.

The current source keeps its early authoring refusal and also refuses query-workflow captures at the query emitter
with `APPLICATION_QUERY_WORKFLOW_OBSERVATION_AUTHORITY_NOT_QUALIFIED`. This
preparation does not enable public queries to observe workflows yet.

Local compilation now derives the existing exact read grants for workflow worker
contracts. Caller metadata distinguishes startup-ready prerequisites from
invocation-only endpoints. Query-only reader credentials and selected loopback
endpoints are projected to that reader, but no worker-ready edge is needed to
start it: it does not contact the workflow gateway during its own readiness. If
one workload also has an ordinary caller grant, startup-ready ordering wins in
both declaration orders. Omitted phases preserve the existing startup behavior;
unknown phases refuse. Receiver authorization is separate from scheduling
metadata, and a phase grants no permission.

Remaining before removing the refusal: actual bundled query-entry execution,
all negative authority/retirement controls across that emitted entry, and native
credential projection gates. The source composition and receiver initializer
controls below do not substitute for those gates. Non-Local targets remain unqualified. No author
callback may reuse another caller's credential or reconstruct the workflow's
preparation tasks.


The Local invocation composition now joins the existing invocation scope,
attach/observe facade and bounded GET transport. It captures selected static
query/binding metadata before execution, matches the current query receipt's
application/operation/version/catalog/audience and principal/context/authority
revision, and uses the reader's own selected credential and endpoint. Ordinary
queries bypass this optional composition. The generic scope still owns the
monotonic deadline and finally retirement. Receiver signature/original-caller/
owner checks and both current authorization checks remain mandatory; constructor
metadata grants no permission.

The helper and generated gateway composition are source preparation. The early
refusals remain. The actual bundled sender and selected native endpoint/credential
projection must still pass their receiver gates before the feature is enabled.


The invocation composition clears its own observer scope around nested ordinary
queries, then restores the outer query's scope. It does not alter other admission
or database async contexts. Admission sealing is raced against the observation
abort signal; a never-settling sealer cannot delay cancellation or later dispatch
a GET after the invocation retires. These source-level controls still require the
real emitted/native acceptance gates before enabling the authoring feature.

The Local sender initializer and query-entry import/execute hooks are now wired
in maintained compiler source behind those same early refusals. Reader and
receiver metadata share an exact query/catalog/root/handler/engine/worker
resolver; unresolved or ambiguous edges refuse instead of silently disappearing
from a receiver grant. The sender resolves the declared worker endpoint only
through its issued loopback map, uses the reader's own workload token and the
existing signed admission codec, and invokes a focused callback factory under
the current query receipt. Ordinary queries register no observer credential
slots; observation queries explicitly reject subscriptions.

The source regression executes that generated initializer and actual focused
callback factory with the real in-memory authority service and envelope codec.
Its GET transport is controlled. It is not the full emitted gateway or native
credential-delivery qualification: both early refusals remain, and no public
query workflow observation feature is released by this preparation. The actual
emitted/native authority-negative, deadline/retirement and credential-projection
gates remain required before enabling the feature.


The source gate also renders the complete maintained Local gateway entry and
checks TypeScript syntax, callback-factory imports, invocation scope hookup,
subscription refusal, required credential slots and duplicate import bindings.
This gate does not resolve every external module or execute the complete entry;
that remains the separately claimed emitted/native gate. Source mutation controls
prove the selected-edge and initializer checks fail for foreign catalog/engine,
ambiguous worker/binding, missing receiver grant, wrong audience/token/envelope
purpose and an unissued loopback endpoint.


The next source gate executes every statement in the complete generated sender
entry after TypeScript CommonJS conversion, with real query gateway, schema,
observer, envelope codec and in-memory authority implementations. Explicit inert
ports supply SQL/context, trusted identity admission and the listener; a controlled
GET port checks the reader token and signed admission. Both request-object and
input/context callback signatures run through the real query snapshot path.
Retained facades and subscriptions refuse after the invocation, malformed input
refuses before another GET, and source variants with a missing factory import,
missing invocation hook or wrong audience fail closed. Owning shutdown joins the
entry monitor and both SQL-port closes in each case.

This still does not resolve or execute a real bundled ESM entry, verify a real
workflow provider/reference, or issue native credentials. The selected graph
binding is a labelled prototype fixture; public authoring and emitter refusals
remain. These source tests do not enable QWO or qualify the approved feature.
