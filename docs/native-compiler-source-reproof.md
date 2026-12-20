# Native compiler source reproof

The native compiler compares the parent-selected discovery and runtime snapshot
with an independently owned child discovery, then re-proves imported bytes after
emission. Refusal means a named comparison could not prove correspondence. It
alone does not establish that authored files changed: different discovery inputs,
ambient authoring state, or a compiler defect can also produce a mismatch.

The following closed codes contain no path, digest, configuration value, original
exception text or source bytes. The child transports only an allowlisted code in
its existing nonce/binding-bound reply. No comparison, currentness fence, resource
custody or refusal is bypassed by this diagnostic change.

| Code suffix after `LOCAL_RUNTIME_SOURCE_REPROOF_` | Check |
| --- | --- |
| `CHILD_DISCOVERY_REFUSED` | Child discovery did not return a graph |
| `CHILD_SELECTED_PLAN_MISSING` | Child has no selected implementation plan |
| `CHILD_BUNDLE_MISMATCH` | Child discovery bundle differs from parent identity |
| `CHILD_GRAPH_MISMATCH` | Child graph differs from the parent discovery graph |
| `CHILD_PLAN_MISMATCH` | Child selected plan differs from parent selection |
| `CHILD_RUNTIME_SNAPSHOT_MISMATCH` | Child migration/web snapshot differs |
| `CHILD_WEB_NOT_CONSUMED` | Child emission did not consume its captured web |
| `DISCOVERY_ENTRYPOINT_MISMATCH` | Scoped discovery used another entrypoint |
| `DISCOVERY_BUNDLE_MISMATCH` | Scoped discovery bundle differs from expected bytes |
| `FINAL_BUNDLE_MISMATCH` | Final byte-only source reproof differs |
| `WEB_CAPTURE_ENTRYPOINT_MISMATCH` | Web emitter requested another entrypoint |
| `WEB_CAPTURE_MISSING` | Web emitter has no capture in the owning scope |
| `PARENT_RUNTIME_SNAPSHOT_MISMATCH` | Parent snapshot differs from issuer cache identity |
| `PARENT_MIGRATION_SNAPSHOT_MISMATCH` | Parent migration snapshot differs after emission |
| `PARENT_WEB_NOT_CONSUMED` | Parent reply does not prove captured-web consumption |
| `PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH` | Final parent migration/web identity differs |

`DISCOVERY_BUNDLE_MISMATCH` can precede `CHILD_BUNDLE_MISMATCH`: the owning
snapshot checks bundle bytes before graph discovery returns. The first failing
check is reported; there is no assertion that other checks passed.

Existing generic source-change codes remain accepted in the private protocol for
compatibility, but new reproof sites use these exact codes. A source-changing
negative control must still refuse. Captured/imported bytes retain their full
qualification rules. Point-in-time checks cannot rule out an A-B-A mutation.

For an unchanged-source refusal, retain the exact code and numeric phase evidence.
Do not increase a timeout, skip source checks, edit installed/generated artifacts,
or assume a consumer authoring correction without a named failing comparison.
A verified original must not be rerun merely to guess a branch. The owning
supplier first qualifies a neutral correspondence/mutation fixture and the exact
packed successor; any subsequent original replay follows its existing milestone
and resource claim.

Current evidence: an unchanged neutral imported-helper application passes real
discovery/emission-boundary reproof; changing that helper after inert emission
refuses `FINAL_BUNDLE_MISMATCH` without evaluating the changed module. This is not
proof that all original graphs pass. A tiny exact prior resolver/output-location
probe emitted identical bytes and did not reproduce the proposed location cause.
A second real authored-workflow probe reproduced graph inequality solely from
compiler scratch `sourceLocation.file`. Workflow serialization now reuses the
existing ordinary-callback durable-provenance rule: those scratch locations are
excluded, while original locations still guide dependency analysis and authored
locations remain in the graph. Executable source and dependencies remain hashed.
This is a generic repair, not proof that it caused the original unnamed refusal;
no consumer authoring correction is established. Canonical child/build/pack qualification remains a
separate gate from the small comparison and IPC tests.

The location audit traced reactive projections, AI handlers/tools/instructions,
operation-principal callbacks, OAuth decisions and identity authentication through
`serializeApplicationCallback`, including selected identity runtime hashing. Both
its generated and extracted branches filter durable locations. Helper dependency
`provenance` remains ephemeral: current consumers use bindings/calls, and no graph
or selected-plan sink for that raw inspection metadata was found.

Legacy server routes had a separate bypass. Their raw extraction location remains
available for closure analysis; graph recording and the returned route used by
bundle emission now apply the shared durable-location rule. The second-kind
regression covers the real legacy graph and route serializers with a labelled
extraction seam, including retained authored locations and helper resolution.

Missing-code regressions invoke the actual owning discovery/web scopes and parent
compiler. The parent cases use real bounded child artifact producers and the real
nominal IPC decoder, but replace artifact emission; physical fixture SQL/web
mutations trigger the post-emission checks. They refuse before workload lowering
and cannot qualify effects or a full original admission. The child non-consumption
case uses real discovery/web capture with an intentionally inert emission seam.

The public inventory generator supports `--diagnostics-only` to stream the
reachable package import closure without vendor type checking. An optional
`--diagnostic-prefix` updates one family while preserving unrelated records. These
modes do not qualify exports, CLI or environment inventory; the full generator and
check remain release gates. The current batch also runs that full gate under its
heavy-host claim, rather than treating a scoped update as complete inventory proof.


## Closed failed-discovery classification

A newly qualified compiler pair can retain a negative-only classification for a
Source-issued failed discovery Result. Catch the exact Error from the existing
local compilation call and pass it to the public
`localRuntimeCompilerDiscoveryFailure(error)` helper. A returned immutable value
contains a fixed `stage`, and optionally a fixed `nativeKind`, `observedCode`
and `observedCodeSource` (`own-code` or `message-prefix`). Copies, wrappers,
JSON, lookalike properties and ordinary unissued Errors do not acquire this
historical Source diagnostic identity.

Stage labels identify the entered Source window: entrypoint setup, bundle,
digest/checks, evaluation, footprint, exports, composition selection, profile
plan, profile materialization or absent application graph. They do not prove an
exact failing sub-call. The native kind is a captured native-Error prototype
classification; it is not proof of its constructor, unique cause or application
fault. Code observations admit only the fixed supplier/public inventory plus
explicit known Source/Node refusal names. Unknown/private code values are
omitted; own-data descriptors avoid getters, proxies and arbitrary stringifying.
No message, stack, filename, source value, module specifier or credential is
included. A known code prefix remains an observation, not callsite provenance.

The existing failed-discovery refusal is unchanged. Only the actual Result
identity can label its bridge Error; the child projects the Source-issued
classification, and the strict nonce/binding decoder admits it only on that
failed reply. The owning parent records the decoded value on its own negative
Error. Decoding DATA alone grants no producer identity, successful completion,
unit/reference, currentness, launch, process join or release authority.

Parent and child must belong to the same qualified compiler tuple. An older
strict decoder can reject the optional new field; this does not authorize an
installed patch, alias, downgrade or mixed-tuple workaround. Missing metadata
can reflect an older artifact, wrapper/copy, unissued failure or unavailable
observation and never means zero failure. Existing phase observations may
already narrow a rejected import/evaluation window without identifying the
inner exception. This diagnostics work is not a causal repair or a consumer
startup/performance qualification.

Pure controls cover the real negative bridge, strict wire/parent factory and
Source branch tags with inert intake/graph-selection seams. Prepared neutral
ESM evaluation and actual parent/child controls remain explicit character
components until their whole effect/custody boundary is selected; their source
presence is not execution evidence.


### Syntax-class observations at evaluation

The entered evaluation window includes the dynamic-import wrapper and its
restoration finally. A native `syntax-error` observation can result from malformed
module syntax, import/linkage failure, or initialization code that explicitly
throws `SyntaxError`. It does not identify a failing module, prove invalid emitted
syntax, or establish application-versus-supplier fault. A parser-only success
does not rule out linkage or initialization.

The fixed Source-known code
`APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED` may be observed from an own
data code field or the existing fixed message-prefix corridor. The projection
does not read that Error's private `diagnostic` object, source hashes or byte counts.
Only a fixed allowlisted prefix may be recognized from an own-data message;
arbitrary message text, stack and filename are never returned. Code presence is still only an observation: ordinary
initialization code can throw the same class or label. Absence means unavailable
or unrecognized metadata, not proof that no inner code existed.

Paired compiler artifacts and the strict failed-reply/owning-Error path remain
mandatory. Prepared neutral evaluation cases distinguish malformed ESM, missing
named exports and explicit initializer failures only at their actual test scope;
they do not reproduce an original consumer failure or authorize an unchanged retry.


### Closed route-transform observation

A paired current producer/compiler may additionally retain routeTransform on the
existing failed-discovery DTO when the fixed parse code came from its own data
code field. The parser emits a separate nonenumerable finite label: unchanged
JavaScript complete, native TypeScript complete/fallback, or TS/TSX/JSX esbuild
complete/fallback. An absent label preserves the older four-field DTO.

The classifier reads only that explicit public own-data string. It never opens
the Error's private diagnostic object or emits its source/file/transformed hashes,
counts, module text, exception graph or arbitrary values. Getters and unknown or
unrelated labels cannot supply it. Strict DATA decoding and the actual failed
Result/reproof/reply/parent bridge retain the label; copies do not issue Error
or Result identity. Ordinary initialization can forge the same public labels,
so this is not unique module/producer provenance, current rights or a retry.

This Source change does not alter parser/transform selection, fallback, intrinsic
bindings, proof/authority guards or budgets, and does not repair the original
failure. Paired normal artifact adoption and a separately authorized changed
original lifetime remain mandatory; old artifacts do not contain this label.


### Discovery Worker and owning server error identity

The maintained discovery Worker and its parent exchange a paired, request-ID-bound
reply envelope. The existing success/failure Result payload keeps its original
semantics. A false Result can additionally carry only the already-issued closed
compiler discovery observation; the parent validates its schema and correlation
before associating it with the received Result identity. Unknown or unpaired
frames fail closed. The actual emitted Worker must be rebuilt with its parent;
source aliases alone do not qualify this protocol.

The owning native compiler refusal keeps its existing message and copies an
observation only from the exact Source-issued Result. Controller close composition
can preserve the first known compiler observation from at most sixteen explicit
operation identities; it does not search a raw Error, aggregate, cause or private
field. Retirement failures do not select an operation observation. Arbitrary
nested aggregates and unobserved failures remain explicitly unavailable.

The existing public `localRuntimeCompilerDiscoveryFailure(error)` remains a
passive exact-error accessor. The version-matched internal
`inheritLocalRuntimeCompilerDiscoveryFailure(target, operation)` bridge exists
for immediate owning server composition, accepts only already-issued Result/Error
identities, preserves a target's first observation, and cannot issue from a DTO,
copy, error field or successful Result. Application authors use the accessor,
not the internal inheritance bridge. Neither helper grants execution, graph,
profile, credential, currentness, process-custody or retry authority.

`applicationFailureObservation(error)` remains the separate five-field
process/startup DTO. It does not gain a compiler field or a universal startup
observation guarantee. The nine optional route-transform labels remain correlated
with the fixed own-code parser refusal and describe a transform path, not a unique
failing module, repair or cause. This Source change is not packed/installed Worker,
application Ready or serving qualification; exact adoption and the original
application result remain required.


### Bundled authoring-tool origin and closed transform frontier

The authoring facade resolves its ordinary esbuild dependency from the owning
package's normal public self-entry, lazily at first tool use. A discovery bundle's
temporary `import.meta.url` is not the defining package directory; resolving a
bare tool name there can miss a nested owning dependency or select an unrelated
root package. This does not select a different engine, an application override,
ambient path or Source alias. Imports of generated workloads that never compile
callbacks do not eagerly resolve/load the authoring package or tool.

An actual Source-caught tool failure may retain one separate finite frontier:
`module-load`, `api-shape` or `transform-call`. Lookup uses only its exact weak
identity and never reads a message, code, stack, cause or private diagnostic.
The existing fallback still returns original Source and the owning parser keeps
its existing refusal. The public compiler DTO may carry optional
`routeTransformFailure` only with the fixed own-code parser refusal and a
correlated esbuild/fallback route label. Unknown/incompatible/accessor fields
refuse; historical frames without this field remain valid. The separate startup
DTO stays unchanged, and no runtime/memory/read/file capacity or authority grows.

Neutral Node resolution fixtures and mocked production-facade controls qualify
only this generic condition and Source observation path. They neither run the
real esbuild helper nor establish the unique cause or repair of an earlier
application failure. Fresh exact artifacts, ordinary adoption and the changed
original application boundary are still required.
