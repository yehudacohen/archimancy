## Durable managed agents

`defineManagedAgent` keeps sessions and pending reviews in the controller's
process memory, so a restart loses every pending approval, and the declared
actor and approval workflow are not executed (the workflow's handler is a
placeholder). Run the turn loop as the declared workflow: each model turn and
tool call a retryable step, each approval a `workflow.emitSignal` decided by an
authorized role, and the session in actor state. The decider already comes from
the admitted principal.

## Conversation and memory retention

`retentionUntil` on conversations and memories is recorded, not enforced.
Enforcing it needs a general model expiry: a declared expiry field per model,
hidden from reads once past, and a maintained sweeper that may delete across
principal scopes under required row-level access. Removing the field instead
would drop a column in existing databases.

## Profile-independent injection order

`application.inject(...)` captures the exhaustive set of assembly profiles
when it is called, so a module that injects named bindings (browser actors,
code agents, research agents) fails when it is included before the profiles are
declared. Capture the selection when the graph is materialized instead.

## Write efficiency follow-ups

Every native-relational model write emits its `models.<Model>.created|updated|deleted`
lifecycle event (`nativeEditLifecycleEvents` requires all three), so each write
adds an outbox row and a public stream row whether or not anything consumes the
event. Emit a lifecycle event only when the graph has a consumer for it (a
processor, workflow trigger, declared stream or satellite relay) and keep the
declaration for later adoption. Measured with 65 writes per operation: 659,494
WAL bytes per operation today, 160,246 when child writes carry no event or
history (`--child-records plain`).

Nested members of a function-native transaction (no outer inbox) still record
their own inbox and result, which is their idempotency; give that transaction
one outer record so its members can skip theirs as model-command members do.
Then the command inbox could keep a digest of a delivery's input instead of the
input, and the relay could mark a published batch in one statement. Measure
each with `scripts/benchmark-write-amplification.ts`.

## Local compile reuse

Verify late credential binding and source replacement through an installed
Local application. Measure generation reuse across fresh state roots.

## Object publications

Qualify the generated publication route across a real Local provider and a
retained application restart. Exercise grant withdrawal from the owning app.

## Protected MCP

Qualify approval-page routing through the public application host in profiles
that use a separate placement service. Qualify protected MCP against externally
bound OAuth providers as well as managed Hydra.

## In-place application updates

Measure query, command and shared-module edits on an installed Local family
under continuous traffic. Stage distinct package installs and qualify rolling
handoff, rollback and stateful provider compatibility. Verify the shared
Alchemy revision delta against a staging apply.

## AWS platform recovery

Qualify the verified CNPG backup path with a staging destroy, restore and SQL
read-back. The archive check verifies base backup metadata and WAL continuity.

## First-party analytics

Qualify physical expiry with the selected PostgreSQL lifecycle. Add an optional
web vitals and error provider for hosted deployments after validating the
first-party request and consent boundary.
The shared summary reader covers traffic and funnel totals. Conversion reads
for narrower audiences still need source authorization.

## Process actors

OpenCode and the Local browser actor preview share the process runtime. The
browser preview covers scoped CDP and request-aware egress for HTTP fixtures.
Next are encrypted lease checkpoints and the isolated Agent Substrate provider.
The live public profile uses host and port grants. The procedure owns path
choices.

## Shared EKS products

Qualify the product profile with a published platform outputs document.
Verify migration and grant readiness order, private registry image publication,
account-scoped JetStream resource ownership and SES feedback consumption on staging.
Verify staging identity by signing in through the internal Gateway and restoring
the dedicated Ory databases, Ory keys and generated product credentials across a
platform recreate.
## Authoring skill and package discovery

The bundled authoring skill now has package coverage and a consumer installer.
Update the [package catalog inputs](docs/building-blocks.json) and the neutral
friction summaries when published package boundaries change.

## Shared inbox product profiles

Qualify the retained SES inbox for each product profile. Exercise exact
recipient matching, scan verdicts, queue redelivery and an operator reply
through the emitted workload identities before an environment goes live.

## Runtime secrets: cluster custody

Revoke through the custodian and the Local privileged setup are done. Next,
cluster: a CNPG managed owner role plus a privileged migration Job (through
TypeKro) that runs the same versioned privileged setup script, with the request
keys from a Secret; a TypeKro-generated Secret per runtime secret (data ignored
by TypeKro), the reader-only mount, and get/patch RBAC on that Secret by
resourceNames for the custodian only, with an API fallback for keys the mount
has not synced. Writers get no RBAC on it.

## Rivet event-log provider (experimental)

`@applik8s/runtime-rivet` implements the EventLog publisher and event consumer
on RivetKit and passes the shared EventLog conformance suite, as JetStream
does. `ActorRuntime.rivet(...)` and its Alchemy-owned Local engine are done.
Remaining work for the event log: an `EventLog.rivet(...)` graph constructor,
and compiler emission for processors, lakehouse publishers and
local-supervisor resources (today these pick JetStream or Kinesis by
execution target).

## Local lifecycle cleanup

Move the AWS-local MiniStack route onto the API-owned Alchemy lifecycle at the
release milestone. Check retained MiniStack state and AWS resource readiness
through that route before deleting its supervisor.

Verify the explicit retained output budget through an installed Local consumer
whose generated output exceeds the default.

## Selective query updates with private configuration

Qualify selective replacement of a query gateway using generation-owned
private configuration. Bind the exact private-file references to the
replacement and keep their owner alive through joined close. Until that
contract is in place, edits affecting these gateways use the ordinary full
update before warm dispatch.

## Local member updates

Qualify a real in-place edit, restore and process fallback in a consumer application with the
selected member update resource, and a host restart after an in-place edit
(it launches the current candidate).

## Local startup observation

Use initial apply counts to compare process readiness progress with host
capacity samples in a real Local run. Measure the resource cost of the
selected workload after its processes pass readiness.

## Warm gateway preparation

Replace repeated whole-module dependency scans with a binding-indexed transitive
worklist while retaining source order, duplicate declarations, import filtering
and replaced-capture behavior. The neutral reverse-chain baseline measured
49/387/1589 ms for 1k/5k/10k declarations versus 32/78/141 ms for the candidate
in single neutral samples. These are source-generator costs with warm filesystem
caches, not application save-to-response timings.
Add five fixed, joined preparation checkpoints covering identity/contracts,
shared callbacks, query writers, gateway source and resources. These narrow the
observed preparation timeout without changing any budget or authority/currentness
proof. Thirty focused regressions (including 96 relation vectors) and eight
selected semantic roots pass. Real changed-response feedback remains pending;
the neutral cost is not an attribution of the application's timeout.

## Warm compiler retirement causes

Preserve original local operation and cleanup causes through incomplete-close wrappers, including simultaneous failures, without changing retirement ordering, held custody, closed public/IPC data shape or request budgets. Five inert opaque-cause/close controls and four selected semantic roots pass. Installed artifacts and actual application feedback remain separately qualified; this is not a timeout diagnosis or performance fix.

## Warm request emission checkpoints

Make the existing emission timeout actionable with fixed correlated substeps spanning emission, composition, source observation, writer quiescence and stage preparation, while preserving actual thrown causes and joined transport. Qualify the real producer/channel/parent round trip and closed timeout vocabulary; do not infer active-stack or unique-cost attribution, change deadlines or claim consumer recovery before the original changed response.

## Declared query database capture

Correct include-projected inline query/view database lowering while preserving original warm callback provenance, exact selected object identity and the existing managed resolver. Cover normal/function-native forms, same-name foreign handles, lexical shadowing, alias collisions, named callback exclusion and changed warm-body preparation. Real consumer changed-response qualification remains open.

## Isolated discovery configuration snapshot

Preserve configuration descriptor and snapshot semantics across the existing Worker boundary: reject accessors/proxies/custom prototypes before cloning, and carry the same nonsecret data to parent selected-profile reproof. Qualify public Worker behavior and compiler Source; do not infer a new consumer/provider/grant outcome or rebuild an unchanged delivered family merely for this entry.

## Profile-scoped bootstrap eligibility

Implement deferred required nonsecret configuration references on role declarations, bound to the genuine selected assembly profile and exact identity-provider token. Keep inactive profiles free of the candidate tuple and preserve the existing transactional one-time role admission. Focused Source controls precede ordinary maintained artifact and real application adoption; Source completion is not installed/operator qualification. See [the contract](docs/profile-scoped-role-bootstrap.md).

## Shared-cohort partial fan-out — correction candidate

Shared-cohort partial correction: a query with generated copies spanning different cold cohorts now re-enters each original retained context separately, rather than regrouping unrelated cohorts. Complete original options and all closure guards remain. The full producer regression found this defect; real SDK fan-out and published-sibling checks are authored for the successor and remain unrun.

## Shared reactive lazy entries — actual SDK correction candidate

The real Local emitter produced a ten-output ESM graph with a reachable lazy module marked as an esbuild entry point. The strict output selector previously rejected every non-root entry point. The correction requires the original producer's full input/output batch, paired dynamic-import edges in the selected parsed-input and emitted-output graphs, and unchanged closure bounds. Original sibling outputs stay forbidden even under a canonical source alias. The SDK regression now retains a shared lazy module through a body edit and joined context eviction, with immutable published sibling/dependency bytes. Source syntax is checked; focused functional/type qualification of this successor is pending the existing host claim. The prior failed tests and successful diagnostic reproduction remain evidence, not a passing application or performance claim. Persistent global factoring remains separate from this bounded two-entry sharing path.

Warm request diagnosis: qualify exact parent deadline-frontier retention on the delivered compiler base, then cut the observed cost bucket. Preserve the 60-second request cap and actual failed application evidence; no timer increase or unchanged replay. Shared-default integration remains separately preserved.

Local warm compiler context pool: qualify bounded joined retention against engine pressure and the actual application startup path. Preserve logical option identities and all currentness, lifetime, publication and native custody gates; shared-bundle integration is a separately preserved work stream.

Genuine shared-output SDK regression — authored UNRUN: add a maintained character test against the original reactive emitter and real workspace SDK, with no generated-service evaluation. It checks a bounded query pair, actual shared-file membership, complete file/image identity and exclusive awaited result persistence; neutral outputs are retained, and normal SDK stop is not joined custody. One selected semantic root and one-file lint pass (zero errors/warnings, two infos); the earlier lint-failed attempt is retained. No SDK test body, image, application, speedup or native/warm adoption has run. Original current consumer repair remains independent; see docs/shared-node-bundles.md.

Bounded OCI source coverage follow-through: separately exercise the actual cold stream-processor shared pair and the single-gateway standalone branch. Both new controls pass with inert SDK output (351 skipped), changed test semantics pass, and one-file lint has zero errors, one style warning and 32 infos. Original production bytes and earlier six-control result are unchanged; no final aggregate eight-case, actual SDK/image/provider/native/consumer or speedup proof is claimed.

Bounded cold OCI sharing — Source candidate/scoped controls: existing query/stream producer requests shared ESM chunks only for unpacked Kubernetes/AWS pairs within its unchanged two-entry build limit. Keep the original build facade/plugins/graph binding/writer joins, full module image identity and strict file table; single-entry/native/retained outputs stay standalone. Six actual producer controls with inert SDK output pass (345 skipped), two selected semantic roots pass and two-path lint reports zero errors, 29 warnings and 33 infos (22 display-suppressed). Genuine SDK splitting/Docker/consumer/performance remain unrun; global stable factors, cross-generation pins and native/warm adoption remain open. This Source change does not enter the independent consumer repair family. See docs/shared-node-bundles.md.

Shared container inventory — scoped Source milestone: the existing Kubernetes/AWS inventory reader binds nested v2 entry and Dockerfile metadata to the actual paths and rechecks all selected bytes using the original strict reader. Both Local and AWS-local v2 paths explicitly remain closed before native preflight. Four new neutral filesystem cases plus one legacy positive pass (27 skipped); two selected semantic roots pass, and two-path lint has zero errors, one warning and three infos. No new selector, authority, SDK/native/image/provider/application execution or performance qualification. Automatic factor selection, complete native/warm reference lifetime and genuine consumer adoption remain open. See docs/shared-node-bundles.md.

Shared carrier correctness — scoped Source successor: keep the public entry-file digest distinct from complete module/image identity; freeze every observed file row before issuing a closure; preserve the exact module failure kind through the existing Result/child diagnostic corridor. A real reactive finisher with inert outputs verifies dependency-only image identity sensitivity, while ordinary and genuine borrowed-pin mutation controls prevent expected-table rebaselining. Original review and failed test-typing history remain; corrected focused assertions and selected semantics pass in separate bounded campaigns, not an aggregate final suite or normal build. Automatic factors, native/warm v2 lifetime ownership, actual consumer adoption and performance remain open. See docs/shared-node-bundles.md.

Shared reactive output closure — scoped Source milestone: retain reachable ESM modules once under the existing output root, include their complete selected bytes/modes/relative paths in component identity, and carry an exact bounded v2 execution-files/container layout. A borrowed original shared-bundle pin covers transitive references and invalidates on release; immutable publisher objects never receive container metadata. Fourteen unchanged codec controls and five final carrier controls pass in separate campaigns, twelve selected semantic roots pass, and two real emitter/owner controls pass with inert bundling (343 skipped). Selected lint has zero errors, 29 warnings and 35 infos. Prior failed attempts remain failed. Default splitting is still false; automatic factoring/export choice, v2 warm publication/custody, actual Docker/installed/native/consumer adoption and performance gains remain open. No source or runtime authority is granted by an execution-files DTO. See docs/shared-node-bundles.md.

Callback metadata contract clarification — scoped CPU qualification: the added actual Node-owner characterization passes separately with 11 unchanged cases deliberately skipped, followed by zero errors in both selected semantic roots. Proxy containers, both arrays and revocation trigger no trap callbacks or Source-file getter reads; the existing revoked-array native TypeError remains a closed refusal. Production behavior is unchanged from the accepted callback-metadata candidate. This optional contract/control follow-up is not a new consumer prerequisite or a portable Proxy-detector promise. Normal build, artifact and actual consumer readiness remain separate.

Callback metadata reflection contract (Source clarification): portable deployment lowering validates ordinary serialized DTO shape/content under the existing canonical JSON semantics; it is not a hostile-JavaScript Proxy membrane. Node Source reproof retains its native Proxy refusal separately. New causal Source-owner controls for Proxy containers, both arrays and revocation are authored UNRUN; no trap-free portable guarantee, hidden Node lookup, broker/API, authority relaxation or consumer result is claimed. Existing revoked-array TypeError is a closed refusal, with no new normalized-outcome promise.

Identity callback dependency metadata — scoped Source qualification: the corrected real serializer/resolver and nominal-origin suite passes 11 controls. A subsequent exact-optional test-DATA typing correction passes its one changed legacy case with 10 deliberately skipped unchanged cases; both selected semantic roots then pass with zero errors. The original four-pass/six-fail fixture assumption and later one-type-error run remain failed historical evidence. Production validation is unchanged across the two test corrections. These bounded existing-input CPU/static checks use normal operator tooling; no normal build, artifact, installed consumer, callback/provider execution, application Ready or serving result is qualified.

Identity callback dependency metadata (Source candidate): deployment lowering accepts the existing captured preparation key and ordered binding/provider resolver inputs alongside source, analysis source and resolve directory. It validates own enumerable DATA fields and dense unique nonempty string arrays, retains optional legacy shapes and hashes the complete callback content. A preparation key or recomputed content stamp grants no origin or binding authority: selected graph correspondence and the compiler's independent Source reproof remain required. The existing nominal-wrapper regression and new metadata/digest/accessor/malformed/legacy controls are authored UNRUN; artifact adoption, application Ready and serving qualification remain open.

Warm query baseline private evidence — scoped qualification: 28 focused controls pass (10 inherited required-cold file-policy, 9 private message/accessor/bounds/I-O cases, 2 actual producer catch/close with inert bundling and 7 parent-locator/public-reader cases); 343 unrelated monolith tests are deliberately skipped. Ten selected semantic roots pass with zero errors. No real application Error/configuration, helper, Worker or provider runs. The correction makes a future issued baseline failure inspectable owner-locally; it does not identify or repair the underlying retained application cause or supply Ready/performance qualification.

Warm query baseline private failure evidence (Source candidate): the original producer baseline catch retains at most 1024 UTF-16 code units of an own native Error message DATA value in the same original private generation, before its existing wrapper/closed IPC projection discards it. This prefix may contain sensitive values: exclusive0600 private evidence only, never stdout/stderr/public observation/ordinary Error JSON or an exported artifact. Stack, arbitrary causes, getters, Error graphs and configuration files are not inspected. Existing private-file checks/bounds/failed-byte preservation are shared with the unchanged required-cold operand policy; parent-owned nonenumerable generation metadata locates evidence without granting a read or proving it exists. Optional diagnostic failure cannot cure or replace the original refusal. This repairs demonstrated information loss, not the underlying application emission failure. Focused neutral filesystem/I-O/producer/locator controls and selected semantics are authored UNRUN; no application retry, new runtime selection or Ready/SLI result is claimed.

Shared Node bundle references — scoped qualification: six real compiler/file/module controls pass, including a component-only edit with one compiler input, stable dependency/sibling files, persisted/transitive reopen, version/tamper/refusal/CommonJS cases and same-physical unused-alias add/retarget/remove identity controls. Three selected semantic roots pass with zero errors; the supported compiler-only normal build passes. Manifests now store unique actual physical reference/digest edges. The original six-pass/16-type-error campaign is retained, not relabeled. This is an opt-in build API, with no automatic emitter/native/container/watcher adoption or measured application speedup.

Shared Node bundle references (source candidate): opt-in compiler build/link API reuses the existing immutable publisher, compiles explicit ESM dependencies once, links component modules by reference, persists/reopens their dependency graph and pins all referenced bytes. Default application/native/container paths are unchanged. Focused real-build/module controls authored UNRUN; no native application, performance, restart or consumer qualification is claimed.

Warm Local private configuration and baseline diagnostics — scoped qualification: the source handoff and closed failure projection are independently accepted. Three real-emitter controls with inert bundling pass; fifteen other passing focused assertions are reused from a separately failed mixed campaign. Twenty-one selected semantic roots and the supported compiler-only normal build pass. This is source/component evidence, not whole-workspace CI, application Ready, a unique prior failure cause or save-to-response qualification. Earlier authored-UNRUN entries below preserve their commit-time status.

Warm Local private configuration handoff (Source candidate): forward the same validated metadata already retained by warm boot into reactive emission, matching the existing cold route. Hydration alone is not emitter coverage. Missing/wrong-runtime proofs still refuse, Kubernetes/direct routes are unchanged, and no new public input or authority is introduced. Neutral real-emitter/inert-bundler controls are authored UNRUN. The retained application failure cause remains unproved.

Warm query baseline failure diagnostics (Source candidate): retain the original failure as a nonenumerable child-local cause while preserving the existing sanitized transport. Capture only exact reactive-owner checks or the actual scoped emission boundary before cleanup, and round-trip those fixed negative labels through the existing refusal/public reader. Unknown or copied Errors remain unclassified. This repairs the demonstrated loss of actionable baseline failure detail; it does not establish the cause of the retained application failure, enlarge any cap/budget, enable a runtime path or qualify a new artifact/consumer. Focused inert regressions and selected semantics are authored UNRUN.

Compiler physical connection family (related Source candidate): agent state and workflow invocation-authority selectors now include physical cluster/database in their existing connection-consistency checks, and workflow selection retains the selected graph database provider alongside its runtime. Logical authority namespaces and model/table sharing remain distinct; no new transaction eligibility is granted. Neutral agent pre-bundle refusal and both-order workflow contradiction/shared-connection controls are authored UNRUN. The completed HTTP/dependency predecessor has three actual focused passes and independent Source ACCEPT; the descendant awaits its own focused qualification while the consumer owns the shared host. Delivered d3 artifacts remain unchanged.

Compiler shared database-environment consistency (Source candidate): reject different physical cluster/database names behind one connection environment using the existing compiler dependency owner. Preserve logical authority namespace separation, same-connection model/table sharing and all selected-store/secret checks. Three focused existing HTTP/dependency graph-DATA regressions pass, including both graph orders and logical-namespace compatibility. Semantic types, emitter/SQL/provider, artifact and consumer qualification remain separate. Delivered d3 artifacts remain immutable and are not replaced by this descendant.

Operations normal-build constructor compatibility (Source): keep private retained-continuation constructor refusal as an explicit nonreturning branch, capture string limit JSON before decoding, and initialize every accepted private field. Existing binding/clock/transaction/quota/lifetime rules and unselected status remain. Focused malformed-constructor controls and current normal Operations/compiler build qualification pending; no new public API or runtime selection.

Native authority lock-scope entry (unqualified implementation Source): capture an internal optional binding to the existing canonical scoped facade before native command/root/Model.edit/terminal work. Generated same-provider HTTP/agent edits and exact-connection processors acquire catalog→authority before business locks while retaining actual final receipt revalidation, protected clock and original SQL settlement. All lookup/nested/related metadata copies forward the original captured scope without evaluating a later accessor; nested capture precedes parent driver awaits. The original named revalidator lookup/receiver/order remains separate from rest copying. A callback shape supplies no authority; legacy/foreign-store/other-writer compatibility and public native admission remain open. Neutral lifetime, selected-binding, embedded-SQL rollback and emitter controls are authored UNRUN; no semantic type/runtime/consumer result is claimed. See docs/public-native-transaction-frontiers.md.

Native Local Hatchet selected physical ports: declaration/issuer/closed first-refusal Source and focused regression/selected semantic checks complete; compatible artifact and original consumer Ready/warm verification pending. Preserve full-tuple validation, retained identity, sibling separation and late freshness; no automatic allocation retry or ownership inference.

Public native owning integration design: reuse the actual native kernel and existing authority withinTransaction scope; reconcile catalog→authority→business ordering with all participating normal writers before public selection. Derive both-scope facts at actual create-before-insert/update-before-and-after/delete frontiers, preserve protected clock and exact input/model/identity, and retain one genuine outer root through original journal/commit settlement. No new authorizer/API/runtime or observed deadlock is claimed. See docs/public-native-transaction-frontiers.md.

Private native two-scope DATA predicate (unselected Source): evaluate BOTH the closed explicit permission and operation scopes over bounded input/target/model/identity JSON. Missing, nonscalar and differently typed facts remain unresolved through ne/not; no coercion, inherited fields, callbacks or authority dimensions are supplied. This pure predicate has no production caller or public export and cannot prove policy currentness or actual fact provenance. Genuine selected native ownership, scope-to-command binding, dispatch/concurrency/terminal/result/commit and original consumer qualification remain open. New controls are authored UNRUN.

Private committed-request capacity (unqualified Source): the existing policy writer initializes stable application/operation history only in a proved fresh authority namespace. Every canonical new original charges both current sliding-window counters using SQL time in the same transaction as the original and business work; a second-row failure or failed commit rolls back the whole prefix. Policy/catalog/window changes do not reset history. Missing retained counters require explicit migration, and exhausted storage refuses. This is committed-request accounting, not complete failed-attempt, ingress, concurrency, cancellation or terminal-result protection. One provisional repository frame admits only one new original; that is not cross-repository concurrency proof. Existing native/public guards remain closed. Related controlled SQL and inert regressions are authored UNRUN; two helper lint fixes have separately recorded narrow static evidence, not runtime qualification. See docs/public-native-provisional-transaction-composition.md.

Native authority revalidation transaction fence (Source candidate): reuse the existing facade owning-transaction check for revalidate, rather than silently retaining an ambient repository transaction when another handle was supplied. Same-handle pre-commit revocation and rollback restoration have a focused controlled embedded-SQL regression; current qualification pending. No new identity, permission, transaction API or public mutation grant.

Explicit native-child public-purpose policy (unqualified Source): typed `postPublic` can select actual existing `application.permission(...)` bindings through `nativePermissions`. The same registrar/replay carries bounded declaration IDs; compiler projection requires their exact actual manifest definitions and captured command closure, binding child versions, operation/permission scopes and manifest revision into the existing policy. Canonical publication/read reprove current application-owned permission rows under the original locks; absent, retired, changed or foreign permissions refuse. A copied binding, dependency or public classification supplies no child purpose. This first subset excludes raw native edits, scoped/private models, additional read/effect families and cross-database graphs. Carrier construction now requires explicit current child policy but remains DATA, not dispatch or scope-evaluation permission. Existing native guards/public emission remain closed. New controls are authored UNRUN; quotas, terminal/result handling, real assembler, runtime and artifact/consumer qualification remain open. Earlier private checkpoint entries below retain their historical scope.


Private atomic policy-set publication (unselected Source): extend the existing canonical writer with exact captured single/set modes, bounded full-member hashes, application-budget coherence before/after writes, per-member previous-content CAS and one outer commit/revision. A stale member rolls back the full set; single updates cannot split the global budget. Untargeted/historical policies and originals remain, with no omission-as-revocation or automatic collection. No genuine producer/factory/public HTTP/native quota permission is selected. See docs/public-invocation-policy-publication.md.

Private public-invocation policy contract (unselected Source): bind all explicit operation/application request, window, concurrency and original-retention/result limits plus fixed transport/credential/result/effect semantics in canonical policy content, actual reader projection and whole-frame reproof. Missing/legacy limits refuse; same-revision changes retire the frame. No atomic quota/result enforcement, public factory/route, genuine compiler/configuration binding or native permission is selected. Prior exact f86 compiler artifact and consumer continuation stay frozen. See docs/public-invocation-policy-publication.md.

Query compiler startup witness diagnostics (Source): preserve the actual closure owner's closed witness-miss label through the real boot catch, existing startup/refusal phase encoders/decoders and issued public initialization-error projection. Reuse a pure pre-bootstrap miss taxonomy; keep witness checks/caps/budgets/fatal and joined-retirement semantics unchanged. The generic witness phase cannot identify a unique file or cause; no retroactive diagnosis or elapsed-time attribution. See docs/local-query-compiler-checkpoints.md.

Private canonical public-invocation policy publication (unselected Source): share the exact bounded policy decoder between the reader and writer, and reuse canonical authority revision SQL. Match captured compiled-policy DATA and the actual current catalog under existing catalog-then-authority locks, use previous-content whole-document CAS, preserve original rows, advance revision atomically on change/disable, and acknowledge only the outer transaction. Controlled SQL and current facade regressions require qualification; no genuine compiler producer/deployment factory/public route/native budget or commit integration is selected. See docs/public-invocation-policy-publication.md.

Private canonical public-invocation PostgreSQL backing (UNSELECTED Source): reuse the existing catalog-then-authority advisory locks inside a new outer begin; bind current canonical v2 policy rows to exact deployed catalog/operation/compiled policy content and current authority revision. Stable original rows insert without overwrite in the same existing authority store; activity does not bump policy revision. Policy writer/compiler selection, abuse budgets, native effects/terminal and HTTP remain open. No public factory or runtime grant. Accepted logical operations include post-query validation; rejected detached writes force rollback rather than committing under a successful driver result.

Private public-invocation owner lifecycle correction (Source candidate): register accepted work before any repository dispatch; reentrant close must join the actual transaction settlement, including synchronous dispatch failure. Closing before queued dispatch rejects without entering the repository. No runtime route or canonical backend is selected.

Versioned public invocation foundation (UNSELECTED Source): closed string-only v2 request/receipt/native-carrier DATA, revision-independent original coordinates, private active-transaction nominal handles with current-policy/original reproof and original receipt restoration. Existing v1 admission/principal/query rules remain; old native entrypoints explicitly refuse the new carrier before connection/effect work. The genuine canonical repository/policy locks, atomic budgets, native reservation/effect/result transaction, public result reader and HTTP selection are not implemented or qualified. No browser credential or anonymous mutation grant.

Private browser mutation transport building block (UNSELECTED Source): bind a canonical host-selected exact origin before emitting strict JSON POST/Fetch Metadata/non-simple-header checks, with explicit loopback policy only. Factor the existing optional Origin metadata source without changing its emitted bytes. The new transport guard has no production caller, identity/admission/token/replay authority or runtime support; complete canonical public-invocation and native transaction integration remains open.

Explicit public browser mutation admission (proposed design): complete the canonical non-identity invocation subject/receipt, exact operation/policy/origin binding, strict browser transport, bounded atomic abuse budgets and original idempotency/commit/replay semantics through the existing HTTP/authority/native-command pipeline. Existing authenticated POST, anonymous-query-only, identity-flow and signed-webhook contracts remain unchanged. See docs/design-public-browser-mutation-admission.md. Source candidate now connects typed postPublic declaration, genuine selected-profile/nonsecret origin snapshot, catalog-derived canonical policy DATA and a private binding bridge to the existing transactional publisher. Public HTTP emission remains explicitly unsupported; budget/replay/result/business-effect native composition, runtime selection, qualification and real consumer adoption remain open. New Source controls are authored UNRUN; no runtime permission or qualification is supplied.

Captured native rewrite syntax reuse (Source successor): pass the original captured Buffer into emission and validation rewrite phases. Decode/hash and revalidate import policy/current anchor mappings on every call; reuse only detached syntax facts from that exact unchanged Buffer. Preserve the string fallback and reparse changed or copied buffers. Qualify exact output parity, parse counts, mutations, unsupported loader styles and missing/current anchors without evaluating generated source. No resolution/currentness/authority cache or customer gain is asserted.

Private byte-cache attempt binding (Source successor): snapshot lookup identity before store reads, own returned cache bytes/witnesses before replay, and capture publication identity/witness/output bytes plus fresh replay witnesses before currentness awaits. Qualify delayed revalidation/store/replay mutations with real neutral files and retained incomplete-closure refusals. This fixes a separable current-versus-consumed DATA boundary; it does not supply the missing concrete persistent driver, complete configuration/plugin/unit closure, affected-target selection, CLI/native adoption or serving improvement.

M2 cooperative compiler shutdown (Source successor): qualify early writer cancellation before pending-admission join, private preflight single/batch/queue/late-reply/rotation cancellation and the original error/reentry/pin/store fences, including causal actual integrity-only configuration cancellation, unchanged/changed bytes and copied-code inverses. Run the focused inert controls and semantic types/lint under actual host/resource conditions, then assess real owned-child retirement and normal compatible server/compiler adoption. Preserve failed historical attempts and their distinct failure-only custody. No claim that a close wait timeout is cancellation, whole-operation deadline or successful retirement; original serving/warm-edit acceptance remains open.

Workflow prepared-output publication (Source): carry actual write:false SDK output bytes through the production prepared-build operation, bind SDK relative metadata to its captured working directory and snapshot original byte vectors before later awaits. The private prepare/commit bridge uses those bytes and actual guarded parser observations with the existing baseline codec/store/publisher; output publication/full-byte pin reproof return the publisher's real opaque reference. Every baseline remains closed:false. Outer discovery/authority/currentness and a concrete persistent driver remain unselected and unproved; no Native or performance gain is claimed.

Workflow generated-input preparation (Source): record the exact UTF-8 strings handed to existing generator writes, returning private intended-byte records only after successful write/close. Bind relative write coordinates at call entry; do not reread paths or treat intent as parser consumption. Witnessed builds compare actual consumed generated-file frames with those captured records; unused generated files need not parse. Existing provider/callback writers now use the existing settled-emission join so one failure cannot leave a sibling write running behind a returned failure. This deliberately waits for all siblings and uses declared failure order, retaining falsy/original causes; the records grant no durable write, filesystem, unit, admission or cleanup authority.

Compiler consumed workflow inputs (Source): the ordinary workflow emitter now calls one maintained prepared-batch operation for its original standalone build and actual per-target SDK metafiles. Original target IDs/names/paths and graph identity are bound before preparation awaits; all scoped metadata joins before finalization. An existing explicit witness scope additionally selects the reviewed guarded byte producer and returns its actual joined snapshot, with original plugin priority and cold/unclosed behavior for unknown loads. Compatibility imports reuse the same loader/frame implementation. No concrete persistent driver, affected-only target skipping, complete non-file/unit closure, CLI wiring or Native/consumer/performance qualification.

Compiler consumed probe currentness (Source): retain the original exists/access/Stat decision rather than silently recording a later filesystem state. A detected appearance/disappearance disables eligibility while the original result/error is preserved; a successful Stat supplies its actual consumed kind without a second read. Existing caps and independent fresh verification remain. No permission or absence authority is inferred.

Cleanup container-name compatibility (F3 Source successor): validate only the container-name field against the exact supplier `/buildx_buildkit_${nodeName}` form and retain its leading slash unchanged. Exercise complete and incomplete producer-shaped tuples, bounded alias/private/accessor/proxy inverses, unchanged identifier fields and consistent present volume pairs. Preserve c994/35-test applicability, intentional predecessor RED and first TS2688 failure; no native or dependency selection.

Canonical discovery working directory (Source): explicitly bind absWorkingDir and nodePaths to one captured current directory, replacing esbuild's implicit module-import-time directory fallback for this path. Configuration fingerprints retain that explicit option. This deliberately defines drift behavior; real native resolver and consumer equivalence remain unqualified, and no profile/provider/admission boundary changes.

Compiler final-options witnesses (Source): capture bounded fingerprints of actual canonical builder options and original ordered plugins, including existing write/metafile overrides and start/end mutation fences. Unknown values are not traversed; getters/proxies/toJSON, substitutions and oversized data disable eligibility without changing build results. No environment/graph/plugin-body serialization or complete native package/configuration/toolchain closure, target reuse, outer CLI or consumer qualification.

Compiler native-file dependency witnesses (Source): record bounded actual JS/TS/JSON bytes before native loading and fence identities across the build, preserving the native loader/error result. Unknown/private-looking inputs, changed files, overlapping starts and byte/count bounds disable eligibility. Original descriptor hashing, session bounds and external owning deadlines remain; no complete package-configuration/plugin/external closure or target-reuse/CLI/serving qualification.

Compiler target-dependency capture (Source): witnessed canonical discovery records final native resolver fallthrough tuples through the existing resolver, with bounded metadata, transparent result/error return, fixed recursion markers and no inspection of unknown plugin data. Unwitnessed discovery is unchanged. This adds actual producer observation, not complete native file/config/plugin/external closure, persistent target reuse, CLI selection or runtime qualification.

Persistent output readback compatibility: scope the UUID to publisher-issued placements while preserving the existing read-only borrowed placement/pin contract. Borrowed pins remain outside publisher nominal issuance; no generated reference, writer ownership or join transfer is introduced. Connected toolchain-caller type checking is required in the source regression evidence.

Private compiler output persistence (Source): immutable published placements can be reopened by their root-scoped opaque UUID after a publisher lifetime ends. Bounded canonical pointer metadata and all selected output bytes are rechecked before issuing a fresh placement; prior pins and copied objects do not transfer authority. Existing quotas, exclusive ownership, retained last-good bytes and pin/close checks remain. This supplies output readback for the outer build adapter; fresh dependency discovery, baseline/target integration, CLI selection and consumer performance qualification remain open.

Container build cleanup observation (Source successor): preserve the normal TypeKro helper's bounded optional cleanup data in the existing successful OCI artifact output. Keep legacy absence, explicit unknown/unavailable metadata, deeply frozen identities and the original build-error path; no lifecycle, absence, reclaim or legacy-volume authority. Qualify the pure mapper and current provider types, then normal compatible TypeKro artifact adoption and the original build/registration/failure regression. No implicit version upgrade or runtime qualification.

Original-owner keep readback (Source F2 successor): serialize the full awaited read/publication with the existing update/recovery/restart queue and match the entry Ready revision. Claim currentness alone is not a generation fence. Preserve original lease, issued metadata and joined close; connected final-await updating/new-Ready/unchanged-Ready/authority-loss controls are source-added, not yet executed.

Native graph keep-set owner wiring (Source successor): capture preservation metadata after completed native Alchemy apply with the original lease and actual StateService keys; forward readback only through the existing private lifetime callback. Metadata unavailability cannot become a new Ready gate, final authority remains, and close joins capture. Qualify actual owner/generation/revision/close controls and compatible producer adoption; no public admission fields or cleanup permission.

Alchemy keep-set producer compatibility (Source successor): accept the pinned supplier's normal kind-omitted resource records across both state writers, inspectors and successful history, with strict resource/action discrimination and real producer-shaped controls. Preserve original e905 review/freeze and its 17 manufactured-kind test applicability limit; no installed or cleanup qualification is inferred.

Graph-primary artifact preservation (Source successor): project exact current/previous and successful resource-state versions through a read-only issued keep-set with live selected-member revalidation. Register successful build/container output identities at the existing Alchemy state seam. Keep unselected outer-build/CLI mapping, local artifact resolution, live-provider/use augmentation and legacy adoption explicit; no graph-absence disposal or changed quarantine.

Installed required-warm admission: qualify the application-entry-derived published dependency selection through normal compatible artifact adoption and the original journey. Retain supplier-package membership, source/body reproof and all limits; do not replace missing dependency coverage with vendor prefixes or unqualified code.

Typed HTTP raw-body ownership (Source successor): replace the absent-body
object with empty bytes, snapshot reused chunk storage under the existing
ceiling, release the reader and attempt cancellation on refusal or request abort. Qualify the
actual generated neutral reader for empty/binary/exact-bound/overflow/reuse/
abort/source-error/cancellation-failure cases. Keep one pending read callback
instead of retaining an abort-promise reaction per chunk; qualify many small
chunks with the actual generated reader and observed promise reactions. Preserve signature-before-JSON,
authentication and canonical write authority; no anonymous mutation or CSRF
contract is introduced. Compatible artifact and original HTTP adoption remain
separate.


Selected assembly context (Source successor): derive the private constructor's
immutable assembly-profile context from the existing current selected-plan
grant, preserve absence for legacy selection, and reject branch/implementation
mismatches before construction. Qualify actual generated neutral construction,
selected graph-copy/mutation refusals and typed provider authoring. Keep Ory
adapter profile separate; compatible normal artifacts, real identity adoption
and original consumer startup remain unqualified until observed.


Outer Alchemy build foundation (unselected Source): standard Applik8s.Build provider, fresh discovery per invocation, opaque durable references, dependency-closed affected-target planning and last-good failure/recovery. The concrete persistent compiler adapter, normal CLI wiring, independent-process reuse and actual compilation/serving qualification remain open.

Required unit operand diagnosis (Source successor): retain a known unqualified supplier load privately at the actual load boundary and fail the explicit required-cold tier before graph evaluation. Preserve optional cold/warm delegation, exact nextLoad failure, retired-hook behavior, original unit/currentness and custody. Qualify private-file/no-overwrite/privacy and inert negative-policy controls before the focused real loader/candidate selection. Use the actual operand to repair its owning input/closure contract; do not guess module grants.

Warm injected-context preparation (Source successor): preserve the original captured resolver inputs during body-only dependency inspection; retain exact helper/analysis/resolution comparisons and lexical-scope refusal for newly referenced bindings. Qualify neutral positive, context-removal, malformed, unknown and captured-but-unused controls. This independent eligibility correction does not explain current supplier-unit admission refusal; normal consumer feedback remains the critical path.

Cross-package gateway body admission (Source successor): extract the maintained byte/UTF-8 reader into focused preview runtime/http-body; retain owning JSON/envelope policies and raw agent text forwarding. Wire declared export/type/test resolution and exact AI file/named-import permission. Qualify neutral transport and injected agent/Kubernetes boundaries, then regenerate public inventory and run semantic types under the appropriate resource scope before compatible artifact adoption; no real provider or serving claim.

Private Job controller body admission (Source successor): reuse bounded streaming/unambiguous JSON before envelope decoding and Job/store operations while preserving bearer authentication and existing response diagnostics. Qualify chunk overflow, exact UTF-8, ambiguity/invalid encoding, abort and credential-first ordering with neutral in-memory controls; real generated/installed controller adoption remains separate.

Signal body budget (Source successor): reuse shared streaming/unambiguous gateway JSON admission instead of buffering the entire request before its cap. Qualify crossing-chunk cancellation, declared length, exact UTF-8 boundary, invalid/ambiguous input, aborted reads and original action/read authority with neutral streams. Preserve response codes and transport-owned deadlines; artifact/consumer adoption remains separate.

Managed payment binding (Source successor): refuse absent/blank runtime provider-kind before construction or process-cache reuse; retain explicit simulated and Stripe contracts, existing endpoint/origin behavior and mandatory effect coordination. Qualify missing/blank/unsupported/cache controls with neutral ports before exact artifact/profile/provider adoption.

Managed notification binding (Source successor): refuse missing or blank runtime provider-kind bindings before cached local delivery or idempotency effects. Preserve explicit local inspection and SMTP configuration/credential contracts. Qualify missing/cached/blank/idempotency controls with neutral ports; legacy installation projection and exact selected-profile/artifact adoption remain separate.

Signal retained-response authority (Source successor): check supplied authorizers before memory/PostgreSQL replay and terminal shortcuts; use current HTTP read policy, with the existing PostgreSQL transaction forwarded through generated code. Preserve original receipts/outbox/finalization and one-time grant retirement. Qualify denied same-key/other-key replay, current read revocation, transaction identity and generated delegate with neutral ports before exact artifact/backend/customer adoption. No restored grant or receipt-DTO authority.

Native accessor stack discrimination (Source successor): recover artifact-local coordinates for ordinary Node22 Error stacks through the captured native getter only under unchanged formatting and bounded DATA name/message. Qualify positive ordinary-error coordinates plus negative custom stack/formatter/name cases without invoking those application callbacks. Preserve failed suffix-only attempts: a fully delivered raw fatal suffix may lack a stack for giant source context. No historical cause or real warm-edit result follows from these neutral controls.

Web producer input matching (Source successor): bind declared application to selected application consistently at inference, native capture and Kubernetes emission, before executable reads/output changes; include it in captured identity/scope. Qualify malformed/mismatched/current/legacy/browser/alias and foreign-snapshot controls without weakening provenance or currentness. Keep this independent correction separate from diagnostic-only candidate feedback; it neither identifies a historical startup cause nor automatically delays a matching-input application run.

Same-frame startup discrimination (Source successor): retain an allowlisted child-local phase with the fatal exception rather than infer it from cross-stream delivery. Keep the public exception snapshot separate from latest parent phase observations and legacy absence explicit. Retain only a bounded owner-local post-redaction native stderr suffix for private stack diagnosis, without Error accessor execution or public/private boundary changes. Qualify fragmented/invalid/maximum-size frames, nominal observation and the real neutral preload with unavailable stdout/ordinary accessor stack, then use the exact compatible normal artifact for changed original feedback. No startup cause or warm-edit success follows from diagnostic coverage alone.

Private runtime startup discrimination (Source successor): classify framework-owned constructor-wrapper, validator rejection and missing selected-variant branches with fixed codes; bracket synchronous validation through the existing phase hook and project only the bounded vocabulary through the same framed/nominal reader. Preserve thrown identities/cause links and all profile/runtime/private boundaries. Qualify the generated branches and end-to-end frame before normal compatible artifacts and changed original feedback; Error-only evidence is not a startup repair or unique cause.

Readiness first-failure capture (Source successor): reuse the existing nominal observation for the already-registered closed child frame, preserving explicit unavailable/not-observed status, fixed categories, exact-error provenance, private data boundaries and original close behavior. Qualify the projection and normal artifact, then use actual changed consumer feedback to diagnose startup; no blind expensive replay or reader/authority workaround.

Supplier module qualification (Source diagnostic successor): retain whether an already-refused supplier load is a sealed non-module asset or an unlisted module, including cold-reply, parent-observation and strict durable server preservation. Qualify compatible compiler/server artifacts together. Keep both refusals and the original unit/currentness/authority checks; identify and close the actual generic executable/asset contract before claiming application recovery or warm performance.

Workspace discovery dependencies (Source successor): reproduce a pure workspace module being emitted as an external file URL, then keep its normally resolved physical Source in the discovery/composition bundle. Retain relative-link and physical-vendor controls, byte-change reproof, all selected-root containment and nominal lifecycle contracts. Focused qualification, normal artifact adoption and original consumer feedback remain distinct; no historical rejected operand or runtime cause is inferred.

Private-provider dependency metadata (Source successor): preserve supported base-token private constructors when selected under named bindings, using the same contract predicate as the full authoring reader without importing the catalog. Retain exact selected qualifier/operation and reject malformed/private-looking metadata; constructor execution and compatible consumer adoption remain separate.

Initial-start Source observation: retain fixed public controller frontier on failure, independent from compiler-admission and post-Ready recovery. Keep original Error identity/claim/close and qualify through focused inert tests plus actual normal consumer feedback. No old failure attribution or runtime success.

Preserving Ory identity association (Source successor): wire the existing
bounded projection kernel into the maintained identity runtime after genuine
provider verification/current workspace lookup and before canonical admission.
Keep callback failure outside session fallback, clear stale workspace-derived
authority, and preserve optional credential/cancellation policies. Focused QA,
independent review and actual selected consumer adoption remain pending; no
operator bootstrap or live identity authority is added.

First rejected-root producer evidence (Source successor): capture a bounded,
path-free relation to the fixed root families plus parent/specifier, suffix kind
and nominal unit-coordinate class. Send it as bound early progress, never a
final footprint/Ready grant. Explicit required-warm mode can fail discovery
before artifact emission through the existing failure/retirement path; ordinary
cold mode and all roots/currentness checks stay intact. Focused regressions,
matching normal compiler/server artifacts and the next original consumer attempt
remain separate. Original95 target/cause and fast serving remain unproved.

Warm baseline/containment diagnosis (Source correction): reject unavailable or
legacy unit-less cold baselines before parent preparation and fixed-child unit
opening. A retained root refusal can distinguish normalization, lexical and
physical containment without widening roots or extra I/O. Matching compiler and
server-writer artifacts are required for the new closed diagnostic codes.
Focused qualification and actual first-root attribution remain pending; this
is not a cold-capture repair, warm eligibility or serving-speed result.

Query compiler initialization diagnostics (Source successor): the public compiler reader snapshots fixed issued failure labels before primitive-only serialization. Parent preparation/host-start/boot-send/ready-wait frontiers remain diagnostic only; original budgets, full proofs, selection and joined retirement stay unchanged. Historical missing fields cannot be recovered; actual startup and serving remain unqualified.

Local parser batch rotation (Source preparation): use the existing descriptor
cap and loaded parser until the next member would lose its full timeout, then
join the completed prefix and continue only the unstarted tail. Original child
wall/heap/descriptor bounds, fresh bytes/resolver checks and custody remain.
Authored inert controls and actual qualification are separate; no cross-candidate
proof reuse, measured speedup or delivered-candidate change is claimed.

Local API mutable-state projection (Source correction): bind existing actor and
scheduler state paths outside immutable compiler generations, under the original
API application/profile operational root. Preserve path continuity across body
updates and API reopen, complete inventory currentness, exact environment slots
and provider selection. Focused qualification and actual application startup
feedback remain separate from historical writer attribution.

Focused public Local detector entry (Source preparation): expose the same
maintained watcher at `@applik8s/cli/local-development-watcher` without loading
the command dispatcher. Package/types/test mappings and an import-isolation
control are authored; normal CLI build/adoption and automatic timing remain
pending. This does not change the delivered compiler/server diagnostic tuple.

Retained generation mismatch discrimination (Source descendant): the existing
full-tree comparison projects bounded membership/content/mode counts, fixed
compiler-root family bits and byte direction. Refusal, whole-tree currentness,
origin and private-body limits remain unchanged. This is diagnosis, not a
causal runtime repair or application qualification. See
[the observation contract](docs/local-runtime-generation-mismatch-observation.md).

Public existing Local source detector (Source descendant): expose the same
maintained polling watcher from the CLI root for an already-owning API driver.
No new detector, preliminary compile, controller adoption or lifecycle authority
is added. Detector close and accepted API update ownership remain distinct.
Normal CLI artifact and actual automatic adoption are pending; older CLI
artifacts do not acquire this export.

Existing fresh-admission startup revalidation (Source descendant): share
existing-record admission validation with the first full under-claim selection,
removing only its preceding duplicate issuer selection. Both under-claim full
proofs, whole-host observation, migration/revision/CAS and new-record persistence
remain. Twelve tiny comparator controls passed; ordinary regressions/types,
artifact and actual startup cost remain unqualified. See
[the revalidation contract](docs/local-native-fresh-admission-revalidation.md).

Automatic Local watcher port-policy wiring (Source descendant): repeatable
`dev --exclude-native-port` forwards the shared bounded negative API-host policy
to the sole Local controller. Existing polling and experimental query-body
selection remain; no live-controller attachment, workflow/UI speed claim or
installed CLI transfer. Inert controls are authored; execution and normal CLI
artifact adoption are pending. See [the host policy contract](docs/local-native-listener-host-policy.md).

Native listener host exclusions (source candidate): a bounded explicit
API-host policy is captured before writes and forwarded into the existing
shared allocator's reserved-port union. Cache/retention/cohort identity binds
nonempty policy, and warm reuse retains original physical assignments. The
late whole-inventory freshness guard stays authoritative. Standard propagation
tests/types, current normal artifacts and original application adoption remain
open; see [the host policy contract](docs/local-native-listener-host-policy.md).

Kratos pre-canonical evidence producer (unreleased source): concrete
authenticateEvidence shares the existing session/expiry/kind verification and
negative classification with authenticate. It retains distinct identity and
principal coordinates without manufacturing evidence by stripping admission
fields; ordinary authenticate supplies its same existing canonical fields.
Nine inert first-party Source cases pass; standard tests/types/artifact adoption
and the complete preserving Starter callback/dependency hook remain open.

Ory cancellation prerequisite (unreleased source): forward the owning session
request signal, withhold already-cancelled fetch dispatch and refuse a late
response after cancellation. Existing error provenance, branding, byte/timeout
bounds and role derivation stay in place. Five inert first-party Source controls
passed; ordinary vertical/types and exact adoption remain unrun. This is not a
completed Starter projection hook or provider/consumer qualification.

Internal verified identity projection preparation (unwired source): preserve
the original provider identity/principal/roles/audience/context while allowing
only bounded replacement attributes and expiry narrowing. Cancellation retains
the original callback promise. The complete Starter callback/dependency capture,
selected configuration, verification/workspace/optional admission integration
and exact consumer adoption remain open; this private kernel is not a supported
hook or authority. See [the preparation contract](docs/starter-verified-identity-projection.md).

Compiler emission failures (source diagnostic contract): retain only closed
phase/category/check DATA through the compiler-owned Result, emission bridge,
bound child reply and passive tracer. Per-compilation sealed scopes prevent
reused Error identities lending stale attribution. Existing execution-file
compatibility and all admission/currentness/retirement guards remain. No unique
historical cause or installed/runtime/serving qualification is inferred. See
[the diagnostic contract](docs/compiler-emission-failure-diagnostics.md).

Owning journey completion (unqualified source): a deadline returns an immutable
failed/pending observation while retaining original setup, context, cleanup and
finalization promises. `joinJourney(originalResult)` observes the same completion;
cleanup retries and dependent teardown await actual settlement, and late resource
registration is sealed only after application drain. Joined JavaScript is not
provider/resource absence or lease-release authority. See
[the lifetime contract](docs/journey-execution-lifetime.md). Ordinary source gates,
exact artifacts and consumer adoption remain separate.

Source-derived re-export facades (unqualified source): Vite partitions
canonical UI imports reached through the selected entrypoint's static re-exports.
Each module keeps only its original names/aliases for already published handles;
it does not receive the extending module's full namespace. Ordinary browser
dependency-zone, selected graph/catalog, generated-file custody and runtime
admission checks remain. Exact current source gates/artifacts and original
consumer build/serving qualification remain separate; see
[the facade contract](docs/vite-facade-bootstrap.md).

Versioned authoring/review skill (unreleased source): package the canonical
`@applik8s/dev/skills` authoring entrypoint and construct reference through the
existing development-skill catalog, with exact-artifact checks and friction
classification. This is agent guidance and packaged asset discovery, not a new
runtime or compatibility guarantee. Independent behavioral evaluation, exact
package publication/installation and downstream use remain separate adoption
steps; no framework/application journey stage advances from documentation alone.

Fresh loopback host-port observation (unqualified source): distinguish local
binding occupancy from unrelated established non-loopback or remote-port-only
matches. Preserve all local listeners plus any-state loopback/wildcard conflicts,
bounded complete field parsing, silent no-match and fail-closed diagnostics.
Untyped workflow/workload listener ports retain host-wide local occupancy.
No port reservation, process adoption, signal, historical unique cause or native
Ready is inferred. See [the observer contract](docs/local-native-host-port-observation.md).
Ordinary synthetic regressions and exact artifact/native adoption remain separate.

Helper-local dependency aliases (unqualified source): opaque ordinary calls
reached through different authored helper functions retain distinct graph-only
keys when local spellings coincide. Original functions and source scopes are
unchanged. Root/same-scope ambiguity, runtime-factory aliases, decorated handles,
nominal-only model/query operations and object-operation observations retain
closed conflicts. The additional weak guard only prevents alias relaxation; the
owning operation registries remain authoritative. See
[the source contract](docs/callback-lexical-dependency-aliases.md).
Ordinary regression, emitted artifact and consumer HTTP evidence remain separate.

Managed relational actor attribution (unqualified source): run, repeatable-read
snapshot and observable transaction install the existing canonical admitted
actor and causal requester with transaction-local settings before application
work. Missing or malformed principals explicitly clear both values. Snapshot
isolation remains the first SQL statement; nested snapshots reuse that context.
Scope bindings cannot overwrite the two reserved actor settings. Admission,
roles and change-delivery scopes remain unchanged. Recording-adapter regression
and exact artifact/consumer adoption evidence remain separate.

Compiler-owned toolchain compatibility successor (unqualified source): select
esbuild 0.28.2 exactly for the compiler, with matching workspace direct
requirements. Ordinary consumer resolution, compiler declaration, API/native
pair and supplier publication must agree; all existing byte, Node tuple,
ambient-override, ownership and currentness refusals remain. Preserve consumer
security overrides instead of downgrading or patching installed packages.
Maintained lock resolution, affected QA, exact artifacts and installed adoption
remain required. A prior toolchain refusal is not a SQL migration or Ready
result. See [the installed contract](docs/local-dev-installed-compiler-unit.md).

Local DEV watcher queue correction (unqualified source): a failed update reports
once without retrying that batch; later authored saves already queued during
the update continue serially. Explicit owner close or abort retires the queue,
and aborted updates do not emit late error notifications. Inert fake-clock
regressions and same-controller API-route failure/recovery controls are
prepared. The Ready message states the API operation claim, without promising
that changed native processes retain their identity. No filesystem watcher,
native update or serving performance is qualified by this source change.

PostgreSQL migration diagnostics (unreleased source): existing psql phases
retain the selected planner action and a bounded SQLSTATE-only observation,
with unknown on missing/conflicting/over-limit output. SQL, credentials and
server messages remain unretained; restricted authority and joined retirement
are unchanged. See [the diagnostic contract](docs/postgres-migration-failure-diagnostics.md).
Source tests do not reconstruct historical causes or qualify live migration.

Inferred command policy publication (unreleased source): refuse automatic
browser publication when a selected model command needs application-policy
authorization that the inferred gateway cannot supply. Use the existing
authored public gateway authorizeCommand callback; deliberate authored policies
and canonical grant/public checks remain. Optional transactional beforeCommit
does not substitute for transport policy. See
[the owning contract](docs/inferred-command-policy-publication.md).
Neutral graph QA, packed adoption and live qualification remain separate; no
role/bootstrap or current consumer authority is changed.

Deterministic cron calendar correction (unreleased source): restricted
day-of-month and day-of-week fields match either day; unstepped wildcard day
fields retain the other restriction. Accepted single-start steps extend to
the field maximum, while explicit ranges remain bounded. Missing list/range
endpoints refuse instead of becoming zero. Public injected-clock regressions
cover occurrence admission and duplicate suppression; authoring controls cover
malformed fields. See
[the numeric cron contract](docs/application-schedule-cron-matching.md).
Affected QA, exact artifacts and provider/consumer qualification remain separate;
this is not M2 latency or live scheduler evidence.

Generated aggregate Kubernetes TLS (unreleased source): load the mounted
service-account CA for every request and keep certificate/hostname verification
enabled. Missing, unreadable or empty CA fails before the HTTPS transport is
opened; no insecure or system-trust fallback. Existing token, request, status
and watch semantics remain. Inert emitted-function regressions, affected source
QA, exact artifact adoption and real cluster qualification remain distinct.
This does not qualify a cluster, M2 latency or a consumer journey.

Prepared callback lookup DATA (unreleased source): verified syntax records
use the existing offline, decoded-length- and SHA-256-checked JSON renderer
in its no-memo mode; replay table text is not retained across compile scopes.
Exact decoded records, frozen preparation inputs, independent source/profile
reproof, source-change refusal and lookup-only behavior stay unchanged. This
prevents credential names inside stored syntax text from entering the whole-
bundle credential scan as incidental plain literals. Actual materialized
callback code is still bundled and scanned; no credential kind is granted,
ignored or added to agent projections. Source/component and exact packed
consumer qualification remain separate.

Durable command authorization JSON comparison (unreleased source): compare
Canonical JSON v1 of the actual JSON-persisted evidence, preserving owner,
grant, input, context, target, expiry and array order. Optional undefined fields
are absent exactly as in stored JSON. Malformed, cyclic or unserializable
non-record evidence refuses comparison. Existing receipt IDs and admission
observation times remain excluded; no role, permission, reader purpose or
retained result authority is added. Affected ordinary QA and exact consumer
adoption remain pending; this is not the full scoped aggregate contract.

Physical point transaction fences (unreleased source): serial model commands
and transaction participant get/insert/patch/delete use the same physical
table/identity advisory lock, including absent rows across handler bindings and
logical aliases. Existing same-binding legacy keys remain for rolling workers;
different old bindings remain outside the new shared fence until upgraded.
Participant lifetime is rechecked after each wait. This is not a range/phantom
lock, protected post-lock clock, composite identity or independent receipt-read
contract. Ordinary affected regressions, current types/lint, real PostgreSQL and
exact consumer adoption remain unqualified for this source slice.

Bounded generation inventory reads (unreleased source, unmeasured): overlap
at most sixteen descriptor reads within one inventory observation. Entry/byte/
depth admission limits, original ownership/currentness and full byte hashes
remain fresh. Accepted reads join on every traversal failure; a read failure
cannot become an optional budget fallback. No proof/digest/identity is cached,
no proof call is removed, and no serving-time improvement is claimed.

URI structural schema compatibility (unreleased source): retain the same
WHATWG `URL.canParse` predicate as maintained authoring, all validation work
bounds and unknown-format refusal. Complete affected SDK/query compatibility
regressions and types, then exact cohort/generated/captured rebuild and original
consumer read qualification. Source support is not an installed HTTP repair or
M2 latency result; no product URL-policy workaround or stale marker bypass.

Application-message digest correction (unreleased source): reuse named Core
Canonical JSON v1 instead of locale collation, preserve own prototype-named
JSON data and apply undefined policy to sparse array indices. Neutral fixed
vectors and compatibility/retained-observation limits are in
[the digest contract](docs/event-message-canonical-digest.md). Tests, current
types/lint, packed adoption and durable edge-value migration evidence remain
pending. This does not qualify an event/provider journey or M2 performance.

Starter billing read-state correction (unreleased source): product billing/usage
and research billing templates hide cached or unknown details and controls
until the existing query SDK reports ready, non-stale, error-free data. Failed
reads offer bounded read-only Retry and cannot assert an earlier billing action
had no effect. Mutation authority/inputs are unchanged. See
[the presentation contract](docs/starter-billing-read-state.md); generated
consumer, browser and runtime qualification are separate.

Model command revision preconditions (unreleased source): conventional model
commands accept optional expectedRevision/idempotencyKey invocation metadata.
The same locked command kernel retains revision rejection, policy and durable
replay; staged and synchronous nested routes preserve the precondition. Legacy
adapters refuse unsupported metadata. No new SQL authority, packed consumer
qualification or serving performance result is claimed. See
[the maintained contract](docs/managed-revision-invocation.md).

Native query preparation attribution (unreleased source): closed numeric
phases separate fresh artifact/baseline proofs, maintained workload lowering,
replacement checks, launch context/proofs and full-value comparison. Every
proof and comparison remains fresh and in order. These nested inclusive
observations are not exclusive CPU partitions or a measured latency gain.

M2 lowering and runtime intrinsic follow-up: Node deployment lowering selects native SHA through
the focused deployment-contract/value-digest condition; portable default/root
digests keep the same canonical policy. No digest, nominal membership or
currentness result is cached. Runtime structuredClone and standard error
constructors are source-resolved dependencies; authored bindings win and
ambiguous shadows remain refused. Source, packed conditional resolution and
consumer performance qualification remain separate; no latency gain is claimed.

Starter budget participant follow-up: source now requires the existing declared
policy/reservation/ledger clients and awaits ledger writes before changing
reservation state. Thirteen inert regressions execute the actual callbacks for
missing clients, write rejection/join ordering, limits and terminal replay.
Packed generation, SQL transaction behavior and consumer adoption remain
separate gates. No new participant or private-SQL authority is introduced.

Application-private PostgreSQL candidate (source only, not released): Local
admission and workload lowering can classify an infrastructure-free application
provider only when every private Postgres alias matches the caller's selected
consumer/provider/environment connection. Admission supplies admitted native
connections; lowering supplies only connections present in that workload.
Missing, conflicting, foreign or undeclared slots remain refused. This adds no
URL fallback, Secret projection, credential grant or lifecycle change. Source
qualification, exact packed intake and original consumer adoption are pending;
the neutral 054890f8 warm-edit result does not qualify this descendant.


M2 source follow-up (unqualified, no new serving timing): installation layout
canonical walks share only an already pending ancestor lstat in this invocation.
The shared promise removes itself on fulfillment or rejection before consumers
resume; later reads always perform fresh I/O. Every canonical path, link,
ownership and deadline check remains. Completed filesystem/currentness results
are never cached and the fixed batch width remains four.

Native query lowering now compares the original artifact-array identity after
both strict binding/byte/metadata reproofs. Those reproofs already return their
same nominal array after validating fresh projections. Equal array clones now
refuse instead of passing structural equality; unrelated workload/value
comparisons are unchanged. No byte owner, credential or authority proof is
skipped. Source gates passed 119 cases across six FULL affected files, with one
explicit opt-in profile skipped; compiler FILTERED types passed. These include
settled-read freshness and deletion-removal controls, stricter array-clone
refusal with both reproofs retained, and existing nominal API/byte-owner cases.
The generic 68-package typecheck footer is not whole-workspace CI. Installed
qualification and a controlled performance measurement are still required; no
speedup is claimed. Live qualification is currently blocked by observed installer IPv6
connections stuck in SYN_SENT while IPv4 registry access succeeds. Host network
settings and installer policies have not been changed. M2 work continues.


M2 metadata scheduling follow-up (source tested, not built or packed): the
installation layout reader joins batches of at most four independent member
metadata observations and consumes them in the original sorted order. Every
canonical ancestor, link, ownership, descriptor identity and post-read check
remains; no filesystem, resolver or currentness result is cached. Started work
is joined before failure returns, and a failed batch starts no later batch.
Package/application code is never evaluated by this DATA inventory.

The source gates passed 11 layout cases, including actual-reader serial versus
batched digest comparison, later mutation refusal, completion ordering and
failure joins; compiler FILTERED types passed. The separate cold-handoff source
gate passed 38 cases (one opt-in profile skipped), compiler/server FILTERED
checks and a semantic removal control reproducing the serial-slot wait without
starting a compiler child. These are source results, not installed runtime or
latency qualification. A bounded profiler on the preceding closed c338 reader
observed 2.538/1.757/1.815s per layout, with filesystem/kernel work and main-thread
idle prominent. It does not prove a speedup from this change or uniquely explain
historical timings. Next qualification must include all warm samples, unchanged
sibling incarnation and a successful structural cold comparator on one tuple.


M2 source follow-up (unbuilt/unpacked): a root eligibility decision requiring
ordinary cold compilation now joins only its already-owned persistent compiler
writer before returning the decision. This releases the shared compiler slot;
historical serving/publication byte holds remain until original Ready or joined
close. Pending decisions keep their writer. Failed retirement is sticky and
withholds the cold continuation. Later requests on that retired root continue
through cold, and cannot re-prime or adopt a new warm source. No compiler-slot
width, timeout, claim, byte/currentness or native authority policy is widened.
Current c338 observed warm saves were 82.233/62.679/53.928s; all served changed
responses with beta incarnation unchanged, but two miss60s and the following
cold comparator timed out. Joined close/release is complete; no overall M2/CP2
qualification is claimed. The shared-slot cycle is source-derived; unique cause
of that actual timeout remains unproven pending regression/next qualification.


M2 source follow-up (unbuilt/unpacked): warm footprint bootstrap now hands off
from its fixed30s IPC fence to the remaining already-decoded initialization
budget before expensive unit opening; overlap keeps an independent own-group
fence, and the original parent deadline remains unchanged. Cold bootstrap stays
30s. A fixed pure parent-watchdog preload adds genuine cold load observations
for the warm main dependency without relaxing byte/format/resolution/currentness
checks. The ecfc refusal last observed compiler-unit-open; its exact cause is
still unproven, and this source batch has no new serving/SLI/DEV qualification.

- M2 current b120 installed cold admission is complete (66.424 s; unit present),
  but the fresh serving attempt refused before Ready during warm load verification.
  Original close joined; false native terminal is preserved pending additive
  failure-only custody settlement. Carry the first closed warm comparison reason
  into process diagnostics, qualify it neutrally, then reproduce cheaply before
  a new serving attempt. Exact comparison cause is unproven; no guard relaxation.

- M2 same batch: a retained-path DATA census proved all 51 original externals
  lie outside the old installed compiler-peer read roots and inside the owning
  installation's canonical dependency store. Even after TypeKro static coverage,
  descriptor capture would refuse there. Reuse the maintained own-location
  constructor for installed store selection; preserve workspace roots and deny
  installed-parent/sibling/root hints. Qualify actual neutral own-module layouts
  before one consolidated source/safety/build/pack review. No module or byte
  proof exemption, dependency workaround, vendor whitelist or cap increase.

- M2 owning TypeKro discovery contract: exact ec796 cold admission completed
  (49.778 s, original joined close) but its reusable footprint remained unavailable.
  A separate fresh nominal unit classified all 51 retained external modules:
  45 qualified, six TypeKro public barrels withheld; Drizzle was qualified.
  Discovery explicitly anchors TypeKro to the compiler, whereas checkpoint seeds
  covered planning rather than the full maintained authoring dependency surface.
  Qualify the static-only entry against SDK declaration drift, an old-producer
  negative, opaque/unknown refusal controls, then the exact new pack and installed
  cold baseline. Do not remove the guard, add a vendor whitelist, change consumer
  dependencies or count component evidence as warm serving. Compiler owner.

- M2 installed host bundle: qualify the ancestor-dependency lookup repair in
  ordinary and Bun-isolated layouts, then the exact new pack's installed cold
  admission and automatic query saves/PID/cold comparator. Retained0107 neutral
  host bundling-only comparison reproduced unresolved query-runtime in63ms;
  compiler-owned API/plugins and application unit remain separate qualification.
  Current cold-entry-running/emit-host evidence does not justify a boot cap change.

- M2 installed cold startup: source now retains the correlated closed phase on
  failures and the neutral qualifier copies existing exit code/signal. Qualify
  this new diagnostic boundary on a cheaper installed cold compiler component
  before spending another native serving allowance. The V4 30.658 s child exit
  is consistent with the unchanged 30 s bootstrap fence but does not establish
  watchdog/OOM causation; do not raise limits on that inference. Compiler owner,
  next exact focused selection and freshly claimed component gate. CLI query-body
  now supplies its required reuse-policy partner; actual public CLI/bin/consumer
  qualification remains separate from inert routing controls.

- M2 automatic query DEV: source-wired behind default-off host/CLI selection,
  using one root compiler and the existing API queue/Ready/close. Complete source
  gates, fixed artifact-set eligibility control and focused first-selection
  assessment precede any new actual root run. Then measure public no-argument
  update through the polling caller with changed response, unchanged sibling
  incarnation, cold comparator and joined close. Prior manual neutral two-edit
  results (47.545 s / 45.469 s versus cold 88.916 s; prime excluded) are separate,
  not automatic API/CLI, real consumer applications, n>=3, workflow/UI or stage-7 qualification.
  Cross-gateway edits remain cold until a complete current-artifact frontier
  carries independently retained prior byte references. Compiler/server/CLI
  owner, next accepted complete selection checkpoint.

- M2 footprint preload successor: real Node component and executed-load
  removal controls precede the next focused boundary review. Qualify the full
  compiler cold-to-warm bootstrap only after that review and a fresh canonical
  claim. Non-builtin require resolution remains explicitly unsupported until
  a maintained Node condition/format proof exists; do not infer it from a path.
  Preserve the lazy-load and synchronous per-load hash cost limits in the next
  gate/measurement. Compiler owner, next accepted component/native checkpoint.

- M2 transitive cold runtime footprint is source-wired; do not select the new
  fixed bootstrap/resolver before focused review and the claimed component gate.
  Qualify actual Node22 startup/load/resolve context, opaque/cache refusals,
  proof deadline/helper joining, then a separately bound ONE native tracer.
  Unknown coverage stays cold; those historical components alone supply no served warm-edit number. Compiler
  owner, next focused selection event. Arbitrary filesystem side-input tracing
  remains unsupported, never inferred from module-file hashes. See
  docs/local-dev-external-footprint.md.

- Portable source detection is wired to polling and retires queued dispatch on
  close. Watcher policy and retired errors are represented in the generated
  public diagnostic inventory. Qualify the actual detector under the sprint
  checkpoint; poll metadata is not content-currentness proof and full compiler
  reproof stays required. Exact artifact and CLI qualification remain separate.

- Iteration cost: callback-preparation private-branch batch is source-complete
  (38 -> 2 whole-graph proofs with before/after currentness and unchanged binding
  checks). Obtain focused authority review before selecting it, then profile both
  batching changes on a controlled original; proof counts are not speedup credit.

- Local CLI API-only routing is source-wired for PG-free/server-free graphs.
  Provider-ready startup stays with the same API; the obsolete runtime-capability
  bridge is removed. Retained supervisor transitions have no CLI migration route.
  Qualify under a reviewed claimed native run, finish the three guarded historical
  native-admission fixtures, and wire private warm refresh after the tracer proves
  serving. Reload/retry and host/output route fixtures are now inert API mocks.
  AWS-local still has its legacy startup lifecycle; preserve status/reset custody
  during its separate migration. No CLI warm or full-route qualification yet.

- M2 first native tracer: diagnose the fixed-query priming refusal using the
  new closed boot frontier, then obtain a reviewed successor run. Keep the
  one-private-edit fence until the warm owner can advance its full baseline;
  public cold refresh remains the checkpoint. No warm serving/PID credit yet.

- M2 tracer: query native adoption is connected to the private actual issuer/Ready/cache/close fences in source. Next connect its prepared nominal root to the same compiler execution/Alchemy apply and measure cold vs warm body response with an unchanged sibling PID; do not count source tests as a timing or qualification result.

- CP1: compiler-root candidate/reproof exports narrowed to the focused version-matched subpath. Preserve actual issuer fences; qualify bootstrap, full ingress/drain, parent-death and bounded uncertain release before DEV selection. Module RED9 remains an explicit unresolved baseline.

- CP1: prospective workflow declarations now use the exact joined manifest and
  maintained native lowerer. Native owner/bootstrap selection, private adoption,
  continuous launch custody, workflow ingress/drain/version and live PID proof
  remain gated; no DEV/admission selection or stage credit from source tests.

- CP1 workflow sprint: opaque native candidate provenance re-entry is source
  tested under the existing issuer join. Still gate process bootstrap/selection,
  selected engine/credential, full ingress, materialization/drain/version and
  unchanged-sibling PID evidence; point byte reproof is not launch custody.

- CP1 cold compiler-close plumbing is source-tested: same shared slot/retirement,

- CP1 fixed native issuer/compiler connection is implemented in the private qualification scope. Next: focused safety coverage of the complete caller/hold/join range, then exact-build native bootstrap/ingress/drain/version/PID proof. Claim-loss-driven immediate compiler cancellation and hung observer bounds remain separate; no DEV eligibility yet.

- CP1 exact-root compiler package bridge now exists with temporary historical-hold release after known-safe joins and retention on uncertainty. Connect the actual private issuer registry/cache/claim fences, then qualify the native workflow drain/version/PID gate; no DEV qualification yet.

- CP1 fixed native continuation source: connect the private candidate operation to exact issuer selection/claim fences and the SAME cache join/custody classification; then qualify bootstrap/drain/version/PIDs under reviewed process ownership. Private candidate compilation and non-cached join are implemented but unselected, not an iteration-speed or journey-stage result.
  private owner cancellation, late-result refusal and custody-preserving close
  uncertainty. Focused process-safety review and exact claimed real-child/group
  evidence remain required. Whole-close deadlines, hung parent I/O/preflight and
  an explicit retry/reap path remain open; workflow DEV/drain is not qualified.

- CP1 actual producer diagnosed a static `global` scope-map key as a false
  positive in the location screen. Source distinction and launch-capture
  controls added; qualify the real placement next, then isolated warm/native
  currentness and unchanged-serving-PID lifecycle. No policy activation.

- CP1 notification runtime no longer imports the notification authoring/schema
  barrel. Keep the real emitted-bundle/resolver gate open; this internal cut
  neither grants reuse eligibility nor changes delivery authority.

- CP1 runtime dependency isolation: billing local adapter no longer imports
  its authoring barrel. Continue measured emitted-closure cuts and the actual
  producer/resolver gate; no eligibility widening or speedup is claimed.

- CP1 cold input anchor: exact immutable parent request is available only
  from its genuinely joined compiler result. Link to the actual native compile
  root and complete same-issuer baseline hold next; equal DTOs are insufficient.

- CP1 private complete-baseline references retain actual sibling/generation
  pins across Ready retirement. Complete output assembly, native selected
  currentness/closure and real workflow/PID gates remain open; DEV stays off.

- CP1 changed-context publications retain complete destination file tables;
  execution-file classification, full baseline/sibling assembly, resolver proof
  and selective native apply remain open. The table supplies no cold completion.

- CP1 private warm candidate consumption now re-enters the actual parent owner
  for nominal origin/envelope, source and published-pin reproof. Complete output
  assembly, selected execution closure, native apply/PID and workflow gates stay open.

- Shared relational search invalidation: source reader now raises its replay
  floor across identity-free invalidate/reset records and uses existing snapshot
  rebuild semantics. Neutral update->real collector/journal SQL->search tests
  cover pagination, reset deletion and an overtaken rebuild over inert SQL;
  an in-memory PGlite gate executes real journal/search SQL end to end.
  Pending: live PostgreSQL/packed original intake; measure full-rebuild cost for
  frequent shared mutations before pursuing a bounded model-wide delta protocol.

- D15 request sessions now exercise the path-free parent publication route;
  child stage frames require the actual paused writer, not a nominal copied
  description. Independent process boot/IPC/watchdog/retirement and full
  source/envelope/native/selective lifecycle gates remain open.

- D15 parent publication accepts a closed path-free staging frame against its
  own query file table, with independent existing inventory/readback/pins.
  Remote writer quiescence and actual isolated request lifecycle remain
  unproven; this byte-copy path is not generation/authority/DEV selection.

- D15 source-only query request component now exercises exact revisions and
  acknowledgements through the actual producer/atomic byte publisher; source,
  graph and pin reproofs bracket the advance. Real isolated IPC/watchdog, full
  immutable bundle/authority/native/selective apply and workflow gate remain
  mandatory. Missing advance still holds close; no DEV/admission selection.

- D15 query byte publication now joins accepted warm builds and pauses real
  producer entry/builds while snapshotting. Persistent request/revision protocol,
  isolated IPC/retirement and full authority/lifecycle gates remain open.

- D15 changed-query publication storage is source-wired through the existing
  atomic publisher. Remaining: persistent child request/quiescence binding,
  immutable generation/complete bundle join, resolver/envelope/currentness and
  selective API-owned lifecycle/PID proof. No DEV/admission caller selects it.

- D15 parent-side staged artifact observations are bounded and private-root
  anchored. Atomic publication, request quiescence and immutable output/lifecycle
  qualification remain required; DEV/admission do not select the reader.

- D15 query staging descriptors now require the latest postchecked producer
  attempt; failed later rebuilds invalidate older subsets. Real-context
  composition, immutable generation join and selective lifecycle remain open.

- D15 reactive descriptor composition is source-wired for affected queries.
  Remaining before apply: full bundle join, actual joined compiler completion,
  immutable execution files/pins, selected-envelope/currentness, normal native
  lowering and selective lifecycle/PID proof. No M2 capability is claimed.

- D15 first warm query tier binds one edited target and refuses stale baseline
  replay/target switches. Persistent multi-target body overlays and module-position
  advancement require separate source/closure proof; no general hot loop is claimed.

- D15 edited-module currentness: bounded no-follow descriptor/digest checks
  now bracket private query preparation. Full helper/package/resolver/config
  closure, isolated watchdog/currentness and selective lifecycle proofs remain
  open; normal admission and source limits are unchanged.

- D15 affected-query source selection: all generated copies recorded and
  observed; isolated sibling preparation skipped in private scope. Requires
  real context, complete baseline artifact join/currentness, selective API-owned
  apply/PID proof and the separate workflow CP1 gate before DEV selection.

- Warm producer owner now joins accepted preparation before its first build.
  Isolated process/watchdog, source/envelope currentness, selective lifecycle and
  complete workflow fencing/history remain the DEV checkpoint gates.

- D15 body-to-producer bridge: source/inert query preparation is connected;
  real retained-context changed-response gate prepared. Still required before
  DEV apply: full capture/closure/envelope/currentness/resolution proof, isolated
  warm owner, affected replacement, workflow root/child-safe fencing/history.

- CP1 workflow observation: exact-run reads and an unselected explicit-scope
  history-page candidate reuse bounded selected credentials/transport; empty pages
  never prove idle. Selected v0.94.10 lists from a separately ingested OLAP
  repository; an authoritative operational read/applied watermark is a hard gate.
  Complete selected history, root/child-safe engine fencing and
  actual worker pause/restoration remain unproved; no tenant scan is enabled.

- D15 workflow DEV: actual registration and private planning share one execution-
  unit roster; declared transitive caller observations are planned separately.
  Hosted kinds/handler targets/provider correspondence are checked before caller
  traversal. CP1 must prove root/child-safe ingress fencing and complete provider history.

- D15 workflow DEV: exact-client/factory cooperative dispatch barrier is source-
  wired and inert-tested, including fresh aliases, reentrant dispatch refusal
  and late-binding refusal for observed unbound history. Still required: complete
  generated-owner binding (private returned-runtime identity is source-tested),
  all-client/engine ingress closure,
  complete nonterminal history, exact worker pause/restoration and selective apply.

- D15 DEV: private Local reactive context owner connected (inert-context producer
  gates only). Remaining: isolated warm compiler, body/capture/envelope currentness,
  real context gate, affected apply, complete workflow ingress fence/idle proof.

- Local DEV body candidate: bounded TS lexical binding guard now refuses scope
  escapes/new unresolved globals; no app evaluation/import resolution. Remains
  unselected; full capture closure, warm owner/producer and workflow fence gates
  are still open. Pure body guards do not qualify a DEV loop or M2.

- Execution-file policy validation: per-query post-policy and final post-packing
  strict checks implemented; ten-query causal source fixture. Real-bundler/isolated
  parser 10/85-receiver paired smoke passed at frozen CP1 component heads after
  matching canonical builds and exact joins. This does not qualify the original's
  larger callbacks/import closure or enable ordinary batching. Original full
  admission/rebuild intake remains the consumer acceptance gate.

- Local DEV body capture: source candidate and exact-helper re-resolution are
  implemented without app evaluation; full warm owner/affected producer/currentness,
  workflow ingress fence+idle proof and selective API-owned replacement remain open.
  CP1 must establish workflow feasibility; query-only evidence does not substitute.

- Local DEV sprint: bounded persistent compiler/preflight, complete producer
  witnesses, affected HTTP/query replacement, workflow drain/version proof and
  portable HMR; checkpoint dates and limits in docs/local-development-iteration-sprint.md.
- Fixed-backing probe quarantine: process-local active guard cannot distinguish
  another process from a crashed probe; retain refusal, one owner per private
  root, no cold sweep. Qualified exact-custody owner disposition remains open.
  Probe failures require joined issuer close for delivery.

- QWO complete-source-entry gate parked before iteration-cost priority: both
  callback signatures use real query/schema/observer/codec/in-memory authority
  runtimes over inert SQL, admission and listener ports; six source-negative
  variants plus retained-facade/subscription/input controls. No bundled/native
  qualification or refusal removal. Fold with next production range.

- Wrapper review follow-up: all seven template families have cheap literal/AST
  import and closed-throw guards; focused source alias resolves without package
  fallback, exact empty-context assertions added. Full emitted-entry/build/intake
  remains OPEN; validator closure/fingerprint unchanged.

- M2 producer diagnosis: first actual isolated compiler gate refuses before reuse
  with LOCAL_RUNTIME_COMPILER_EMISSION_FAILED. A fixed neutral direct-Result
  character probe is prepared (default-off, own heavy claim, private bounded
  receipt); not executed and not isolated-path equivalence or M2 eligibility.

- Generated schema diagnostic source: agent local-tool, Fetch actor, lakehouse row,
  managed workflow, command query, reactive workflow/query and workflow worker
  templates reuse one closed copier. Isolated emitted-function regressions cover
  workflow and Fetch; full entries/all-family build and rebuilt intake stay OPEN.

- Saga schema diagnostic source: preserve the exact TypeError boundary and closed
  SDK context at actual input/output validation; four revert controls cover ordering,
  prototype, descriptor copying and immutability. Remote transport remains open.

- M2 source qualification: private issuer-scope bridge now captures bounded
  generation policy before storage and supplies the same joined output owner.
  No public policy/default changes; real producer/Worker/API/PID gates OPEN.

- Source: separate bounded keyword-work accounting replaces enum/uniqueItems
  stringify loops, charges string/format/regex operands, and preserves closed
  refusal metrics. Regex backtracking/compilation and remaining support traversal
  are still unqualified; no total CPU claim. Source tests/controls and exact-head
  qualification precede any next pack;042ff638 remains immutable.

- Protocol source identity: canonical full builds now reject a stale
  content-addressed validator/query compatibility marker before output deletion
  or tsc. Static runtime closure is tracked; erased imports are excluded and
  unaccounted runtime imports refuse. New value requires rebuilt artifacts.
  Source qualification only;042 release unchanged, keyword-cost metering next.

- Structured schema observations: source sweep covers the remaining SDK result
  wrappers and the generated-callable/query prefix corridor. Real in-process
  input/output and no-effect regressions are required; managed orchestration
  result strings and remote/provider error transport remain separate limits.

- Validator freshness follow-ups: Kubernetes inference/emission and nonempty
  managed-model metadata now require v3; source pins added. Real pipeline stamp
  assertion is prepared for the next claimed window. Audit remaining schema
  wrappers separately; do not claim remote structured-error propagation.

- Model schema diagnostic source: preserve closed code and immutable scalar
  budget context at the three message validation wrappers, keeping failure
  ordering/prefixes. Provider transport and live refusal projection remain OPEN.
  Request-entry byte-cap gaps audited; per-keyword CPU policy remains OPEN.

- Validator freshness source: semantic v3 plus current publication metadata and
  early executable inventory checks for generated JS and captured/standalone
  hosts. Closed stale-version refusals; rebuild/Worker/native intake still OPEN.
  c9c3cfda release unchanged; per-keyword CPU charging remains separate.

## Recursive schema validation supplier correction

Source: relative evaluation policy with an absolute ceiling, bounded iterative
node/UTF-8 sizing, typed value-free observations and depth safety; union pruning
and sticky exhaustion retained. Ordinary 100k-element recursive JSON is covered,
with pathological repeated-work refusals and null/enum controls. Exact packed
intake and the original failed operation remain open. Historical model Error
wrappers retain numeric text but structured code/context propagation remains a
separate DX follow-up.

- M2 basic-query SQL source integration: narrow recursive Drizzle driver facade,
  native-query isolation and codec parity; dependency-instance deny-only fs port
  with unchanged vendor source. Source/inert-wire tests only. Real PostgreSQL,
  emitted resolver/Worker, privileged issuer policy and same-controller serving
  response/PID qualification remain OPEN; process reuse default-off.

- M2 selected-footprint source: strict execution-file bytes bind candidate and
  restart identity only after genuine query lowering and the conservative closed
  builtin/module screen. Missing contracts retain complete-context comparison;
  full generation pins still reprove bookkeeping. Real PostgreSQL resolver,
  producer/Worker, same-controller response/PID qualification remain OPEN.

- b67 review source follow-ups: optional runtime-file metadata omits only on
  permission-policy refusal (real umask/shared-context cases); strict present
  contracts and mutation/link/I/O refusals retained. Root/fallback counts now
  flow through parent compilation progress, public update observation and the
  private durable sink, with child-origin rejection. Failed/uncertain roots can
  still exhaust pins until joined close; no general pin-growth bound is claimed.
  Real producer/resolver/native/PID qualification remains OPEN, default-off.

- M2 root-pin source integration: private exact compiler registration is called
  only after joined apply/readiness + current Ready CAS, with claim fences around
  byte reproof; pending/uncertain roots remain held. Retired candidates re-pin,
  retired workload cache entries are removed, quota-to-clean roots retire safely.
  Generation/byte quotas are not recycled. Real producer/resolver, native API/
  unchanged-PID gate and final review remain OPEN; public generation policy off.

- Runtime-file review follow-up: require effective-reader ownership and safe
  permissions for the context/selected files; real-filesystem mode and hardlink
  controls plus an effective-reader identity seam cover refusals. Real query
  producer/resolver proof and joined per-root pin retirement remain hard gates.

- M2 resolver hardening source: direct process builtin/native/config-file loaders
  now retain full location identity, including captured loader methods. Named
  paths only, not complete resolver qualification or a JavaScript sandbox.
- M2 execution-file contract source: query producers record a versioned exact
  selected entry/payload/map/SQL/build-control set; cloud projection preserves it
  and the shared native reader verifies paths/bytes before preflight. Data only: no
  key/guard relaxation. Actual emitter/Worker gate, outside-context resolution,
  per-root pin retirement and original/API/PID qualification remain OPEN.
- M2 original-path source branch: under the internal generation policy, already
  location-qualified closures retain the first complete context without copying.
  Fresh lowering/metadata, context equality and both origin pins remain required;
  candidate count uses the explicit inventory entry bound. Real emitted-query
  closure, per-root pin retirement and same-controller serving-PID proof OPEN.
- M2 artifact-file comparison source: project every file/mode/empty directory
  beneath an artifact context from a nominal completed-generation inventory;
  reprove the whole original generation before use. Storage comparison only,
  no execution grant or launch-selection integration. Producer manifest/metafile
  path churn and outside-context filesystem/resolver proof remain OPEN.
- Update observation review follow-up: independent permanent eight-slot quotas
  for admissions/updates, with retention-cap disclosed; no rolling cleanup.
  Queue/close and optional size-sample bounds covered in source. Batched build/
  Worker gates pending. Per-root M2 pin release/operator diagnostics remain a
  separate gate before exposing generation-retention policy.

- Explicit-update progress: source controller now observes preparation/apply/
  Ready-commit and compiler counters without changing serving authority. Original
  update phase/CPU attribution, per-artifact reuse and bounded preflight parallelism
  remain OPEN; no latency or stage qualification is claimed.

- GET-only query/workflow observation: Local invocation composition prepared
  over the existing scope/facade/transport with exact selected query receipt
  matching and own credentials. Generated imports/codec/endpoint wiring and
  native authority gates remain OPEN; both early refusals remain in force.

- Approved GET-only query/workflow observation: Local read-grant/caller-phase
  projection prepared with no reader->worker startup cycle and conservative
  mixed-caller ordering. Early emitter refusal remains. Callback invocation,
  signed current admission, deadline/retirement and native authority gates OPEN.

- M2 retention review follow-up: quota-to-clean fallback is prepared for optional
  count/byte/inventory/pin limits; origin/storage/currentness failures still refuse.
  Pins remain issuer-lifetime bookkeeping plus point-in-time reproof, not immutable
  custody. Per-root release, execution-footprint selection and real-query/native
  qualification remain OPEN; the public issuer leaves generation retention off.

- Summary-validation mixed-cohort follow-up: source guard now versions generated
  callable adapters and captured Local query web builds, with early closed refusal
  and automatic Vite stamps. Source tests/controls first; matched rebuild and
  native intake still required. No authoring workaround or new execution grant.

- M2 native-origin binding preparation: preserve optional issuer allocation and
  joined completion through source reproof, acquire an original-generation pin
  during genuine workload preparation, and reprove it before reissue. Positive
  real-child/native handoff gates pending; per-artifact execution footprint,
  old-generation selection and original serving-PID proof remain OPEN.

- M2 source preparation: issuer-owned original-generation storage/pins share the
  existing output-reuse lock and joined close; explicit generation/byte/pin bounds
  and nominal allocation + joined-writer + full-inventory origin. Source-only
  policy/custody tests prepared; positive real-child coupling awaits a window.
  Per-artifact closure/currentness, native selection and original PID proof remain
  OPEN; no new execution eligibility or default policy.

- M2 complete-directory byte observation: bounded descriptor hashing records
  every file and empty directory without retaining source buffers. Complete-origin
  capture/reproof rejects copied/data-only observations; explicit host budgets,
  symlink/hardlink/mode checks and deterministic content digests have filesystem
  regressions. Real-child completion coupling, lifetime pins and native reuse
  remain OPEN; this is source preparation only.

- M2 prospective custody prerequisite: allocator receipts retain original
  private/runtime/output directory identities; completion binds the exact joined
  writer without path/marker adoption. Filesystem refusal tests cover copies,
  parent/output replacement, links and weak modes. Byte inventory and pins stay
  OPEN; the real-child coupling gate is prepared, not yet run.

- M2 writer-completion prerequisite: the existing isolated compiler now issues
  a nominal original-directory receipt only after child close and process-group
  retirement. A copy/decoded reply/wrong directory cannot supply the receipt.
  This is writer completion only: generation allocation/byte inventory/pins,
  same-location retention, fresh currentness and real-query eligibility remain
  OPEN; no new live placement or default policy is enabled.

- Deferred `S1-TARGETED-OWNED-PROCESS-RECOVERY`: a single owned-child failure
  currently changes the global process reconciliation generation and re-applies
  the whole root (~263s recovery apply +48s application apply in a ~384s observed
  recovery). Design first a per-process invalidation that skips unchanged effects
  through the existing Alchemy root. M2 remains first; no implementation/stage
  credit. Initial estimate 1-2 engineering days plus original qualification;
  provider/connection-aware targeting is later. See
  [design and gates](docs/local-targeted-recovery-design.md).

- Query schema validation: ordinary `summary` fields are data. Branded error
  arrays and one generated/search callable JSON-Schema adapter
  keep invalid data refused without reserving a consumer field name. Neutral
  regressions and causal controls; canonical emitted/original intake pending.

- M2 closure preparation: retain a closed first syntax-refusal class in the real
  producer gate without changing conservative launch eligibility. Source screen
  and nominal placement regressions only; real emitted closure/placement and
  original same-controller changed-response/unchanged-PID proofs remain OPEN.

- Recovery deadline prerequisite: configured stack provider/apply boundaries now
  support an additive execution check with original lease reproof on both sides;
  destroy remains lease/custody-qualified. Inert-resource real-Alchemy regressions;
  deadline activation and full provider IO cancellation remain OPEN.

- Recovery deadline prerequisite: process execution and trusted retirement
  currentness are separate, with native retirement bound to the original borrowed
  lease. Real-child cancellation/lease-loss guards prepared; whole-apply deadline,
  Docker/migration intent separation and OS suspend qualification remain OPEN.

- Native claim-loss source: restricted-role initial/running SQL readiness now
  shares the owned-pool retirement join; no capability after loss. Full apply,
  migration and remaining IO cancellation/deadline/resume remain OPEN; native
  original and real-server acceptance still required.

- M2 query placement source: default-off `eligible-http-and-query` prepares nominal
  graph/lowering-bound immutable publication and pins; exact metadata/relocation,
  private-file and quota fallback regressions. Real emitted-query and native
  same-controller response/unchanged-sibling-PID gates remain OPEN behind the next
  heavy window. Earlier blanket query-ineligible notes are superseded only for
  this opt-in source scope; no original qualification or speedup claim.

- Native SQL cancellation source candidate: shared idempotent owned-pool retirement
  now reaches Hatchet operational readiness and framework bootstrap. Qualify real
  server rollback and packed/native/original paths. Restricted-runtime admission,
  retained migrations, other transports and full Alchemy apply cancellation remain
  open; no general terminalization or stage advance is claimed.

- Native claim-loss source slice: latch first loss, preserve the signal through
  borrowed authority, and cancel/join readiness probes and capacity commands.
  Qualify canonical/packed/original paths; non-cooperative Alchemy apply/SQL
  cancellation, bounded recovery apply and suspend/resume terminalization remain
  open. Never release custody merely because an abort was requested.

- Bounded-close source candidate: passive join-stage/elapsed/count snapshot and
  bounded caller wait preserve the original custody join. Qualify packed native
  API; recovery-apply cancellation, scheduler/resume fencing and finite owned
  effect terminalization remain open. `close-incomplete` never releases a claim.

- Query workflow observation: invocation isolation component is qualified;
  wire its factory into real query execution, issue only selected caller slots,
  qualify caller/endpoint cycles and full emitted/public/native paths, then
  remove the early refusal. Unissued component tests do not close the feature.

- Provider-accounting RLS handoff: source candidate installs admitted selected
  scope in every read/write transaction. Qualify canonical runtime imports,
  frozen revert controls, and native restricted-role/original intake before
  declaring the original accounting failure resolved. Query workflow observation
  remains early-refused while its complete emission/delivery gates are unfinished.

- M1/M2 compile-cost source candidate: Local query gateways share the maintained two-entry standalone build path with streams. Real emitted closure/byte parity, memory and native gates pending; no per-artifact or PID reuse claim.
- M2 custody prerequisite: native misses allocate a fresh exclusive generation directory; no same-key overwrite/adoption.7 filesystem cases cover same-key, legacy, foreign/weak/missing/linked roots and concurrent allocations; native issuer/worker integration queued behind original51.
- M1 source candidate: active-issuer current+one-prior generation cache, unchanged complete key/fresh validation, joined close; native integration and performance unqualified. M2 native query is reactive and whole-generation cwd/external closure proof remains open; held provider re-admission remains held.

- Query workflow capture: neutral 17-name reproduction and parent-before-traversal replacement qualified as a prototype; read-only facade tests and nominal same-application checks. Feature remains fail-closed/unwired while exact GET-only query grants, invocation scope and issued Local transport are qualified; receiver source tests and causal controls now cover both current authorities and mutation/anonymous/foreign-owner denial. Emission/native integration and provider/original qualification remain. Keep the existing reference caller/owner checks. No provider token sharing, authoring replay or subscription promise.
- Registration regression:2ce6199d withdrawn; adc32ccf development correction released with 30 declaration/caller layouts and SDK legacy dual-worker coverage. Parsed captured/CommonJS binding audit is on a successor. General arbitrary free identifiers remain outside the check; workflow-capturing query lowering remains unsupported with an early refusal.
- Registration/owner observation intake: shorten Local SDK/positive confirmation to30s+20s; raw UUID-only owner reads, signed-reference resolver remains open; recapture silent canonical build with command/provenance receipt. Multi-provider failed-root readmission HELD by coordinator policy; M2 next.
- S1 Hatchet operational database: source-owned value-free SQL frontier and transient running-container confirmation prepared; exact-head source controls/build/pack pending. Original retention-call connection-reset root cause remains unproven; other provider database policies unchanged. M2 work preserved separately.
- S1 readiness uncertainty successor: continuous unready episode bounded at 60s; exhausted observation ends the owning lifetime with a closed code and zero automatic reconciliation. Source/gates pending; previously released add8145b remains immutable. Deferred 073af998 live-controller tests + M2 scope docs fold into the next production range.
- S1 passive recovery policy: same HTTP frontier needs 3 failures over 10 seconds; overdue/unobserved samples cannot authorize repair. Live Ready projection/endpoints withheld during confirmation; dead/stopped existing routes remain immediate. Real controller + emitted authority-child regressions now cover busy, dead and sustained-failure paths. Original failure cause, bounded handling of permanently unobserved checks, targeted repair and M2 stable closure placement remain open.
- S1 incremental source update: same-controller clean update is maintained; content-addressed artifact reuse and unchanged-process M2 remain unqualified. The first proposed scope is one reactive query-gateway family, with complete execution-closure/currentness and placement proofs; see docs/local-incremental-update-qualification.md.
- Compiler watchdog successor: independent750ms in-flight probe age fence, including first/later missing callbacks; closed probe-age-bound diagnostic. Source gates and real Worker qualification pending; released9c unchanged. Probe-load root cause remains unproven.
- TOP compiler watchdog: named closed unavailable checks + bounded3/750ms gap, every build lifecycle paired beyond256 diagnostics. Original failing check not identified; real Worker/source controls pending.
Automatic recovery observations now freeze the first trigger and current phase when
reconciliation fails. `controller.recoveryObservation()` reads that bounded snapshot
after failure or close without a claim, probe or state write; it is diagnostic only.
Stored `status()` still refuses unresolved authority. Successful Ready and explicit
source updates clear the active trigger. No original trigger/cause is established.

- Automatic recovery trigger: source retains existing approved code and first passive readiness workload/check separately from later reconcile phases; liveness snapshot includes the admitted process id/node. No policy/deadline widening. Generic helper regression prepared; exact controller/dispatch gates join the timing prerelease.
- Recovery timing terminal fallback: scoped finalizer/non-stack failures retain a closed configured-root-lifetime snapshot, preserving earlier phase evidence and origin groups. Bounded primitive/source controls pass; real configured-root finalizer gate remains queued behind the current original replay.
- Recovery parent-loop attribution: bounded loop histogram, named compile/plan/apply/destroy/currentness phases and operational-state synchronous counters prepared. Real150ms parent-stall observation and two source-revert controls pass; full package/provider gates and original multi-second cause remain pending the shared heavy window. Terminal-probe present/denied is now distinct from historical EPERM; acceptance unchanged.
- Admission diagnostics: detach startup/terminal flush from API result and claim queue; current status is an observation, not a flush receipt. Source prepared; physical qualification pending the shared heavy window.
- Recovery custody EPERM: three frozen-head neutral comparisons pass; closed exact-group observations and retained rejected-barrier handling added. Original cause/recovery and compiler-issued identity-path coverage remain open.
- Native admission observation: isolate numeric persistence/deadlines in a fixed diagnostic Worker; original sink-timeout replay remains open.
- Compiler native-memory follow-up: source bounds native preparation/build
  concurrency, captures sampled own-group RSS policy and independently fences
  blocked/orphaned jobs. Per-invocation queue/time/purpose/RSS data is prepared.
  Persistent esbuild PID peak cannot identify one invocation. Original43.55min,
  parent8.72GB and sink io-timeout remain open until controlled/original intake.

- Native compiler-process handoff: source checkpoint moves TypeKro emission off
  the API loop with source/plan-bound private IPC, original-proof parent lowering,
  final file/source reproof and bounded child bundle observations. Canonical build,
  real-process regressions, controls, two-pass pack and original performance
  qualification remain required; JetStream custody follows this critical slice.

- Admission diagnostics: bounded permanent slots prepared; no destructive rotation. Full-mode child heap and original phase attribution wait for the shared heavy host.

- Native admission cost: successor removes duplicate cold parsing while retaining streaming integrity and full cached parser checks; adds captured parser host policy and durable bounded numeric phase snapshots. Original phase replay and safe off-loop artifact emission remain open; no performance target or heap-abort closure claimed.

## Admission cost attribution

- Fixed-vocabulary numeric admission observations and passive in-flight sampling are implemented. Whole compiler qualification, original phase evidence and parser/full-emission isolation remain pending. The source-bound corpus benchmark is separate from full admission and does not establish its OOM cause.

## Local admission resource follow-up

- Source-confirmed captured validation metadata retention is now scoped and cleared on compilation settlement; neutral handoff, failure, late-context and concurrency checks cover it. Original admission heap attribution and isolated-parser activation still require corpus measurements, package qualification and review. No journey-stage change is claimed.

- ESM preflight P2 successor: preserve discarded-result loader reads and called default-parameter effects in a non-executed analysis copy; clarify init-time indirect invocation limits; reject Local lakehouse redirects. Exact source review precedes stable qualification.
- Local ESM feature detection: safe guarded loader probes qualify through non-executing lexical analysis and actual Node differential controls; original captured replay and arbitrary dormant-helper invocation remain unqualified. Local lakehouse forwarding now restricts issued endpoints to literal loopback.
- Native Local DuckDB P0: managed host is the one publication/query owner; broker publishers forward validated envelopes over the existing authenticated endpoint with exact required-reader/endpoint metadata. Standalone owners and lease guards remain. Real generated-host/HTTP/DuckDB publication/query/duplicate/close/reopen evidence; full original matched-web/native/broker replay remains next. Custody producer commits are parked separately at17d8c40b and excluded from this urgent release line.

- 4751661e P2-A Fetch evidence audience projection fixed with emitted-function verification and resource/expiry negatives; next clean source slice, not part of released475 tuple.
- HTTP provider-evidence audience aligned with the compiled application via the existing canonical admission seam; neutral OAuth URI/foreign scope/revocation/no-grant checks. Original snapshot replay remains the intake gate.
- Local search-projection cursor/DB required-reader gap closed with a neutral actual-emitter regression; remaining emitter reader audit and original receiver readiness remain open.
- Startup failure visibility successor: closed phase/transport/framed-header snapshots through source-registered public failure summaries, no private messages/values, real alive-child, masking, direct-Bun and throwing-observer regressions; unavailable direct-runtime transport and isolated best-effort refresh. Bun preload lifecycle/provider qualification and the original administration receiver wait remain open; relative-loader feasibility is not a shipped fix.

- Reader-review corrections: registry-keyed processor metadata with unscheduled stream DB coverage; explicit Local worker registry refusal; selected test callers updated. Search projection cursor/database reads are Local-reachable and remain an explicitly open family. Broader required-reader coverage remains incomplete.

- Typed HTTP admission diagnostics: closed phase/denial-code observation before handler/workflow dispatch, with unchanged public403 and authority checks. Exact original denial classification and source-vs-runtime authority ownership await the next rebuilt-web replay; gateway/durable-operation diagnostics remain separate.

- Managed fresh physical identity: scope issuer-derived JetStream/S3/Hatchet tuples to existing API operation + explicit private root, preserving logical `.identified()` and explicit PostgreSQL inputs. Same-domain foreign resources and old allocation-state adoption remain refused; original consumer fresh replay is required.

Native Local readiness now retries the verified Bun `ConnectionRefused` transport code while an owned child binds. Unknown errors still reject; readiness deadlines and currentness/identity fences are unchanged. A real Bun parent/child regression proves refused probes, listener-bound success, expired-deadline refusal and exact currentness failure.

- Original same-lifetime recovery: public controller automatic exited-child detection/reconciling/Ready CAS now qualified over real child/Alchemy/SQLite with inert Docker/SQL. Imported web/v6 original failure remains open; next replay must bind controller status and failure groups to PID/listener observations.

- Explicit query POST: genuine same-application custom view/native query binding, method-aware catalog/host/receiver ownership, bounded input and original query authorization/budgets. Ordinary mutation idempotency remains unchanged; original consumer replay is the acceptance gate.

- **Next: S1-FAILED-FULL-ROOT-RETIREMENT-CUSTODY** — source now consumes a source-issued sealed initial-child inventory plus original API/native pointers and settled retain-only physical custody into a distinct failed-initial observation. Qualify/review/pack this future-root evidence path, source successor now adds a bounded released-epoch confirmation route for one PostgreSQL root; bounded retained-name re-admission is now implemented for the one-PostgreSQL, no-authored-migrations case and awaits exact-head review/pack. Broader roots remain open. Previously Ready recovery failures need generation-complete process custody; historical roots without original receipts remain refused. Re-keyed replay creates a separate data lifetime.

- Startup failure wrapper conformance: preserve grouped observations through deployment lease/native claim/controller close, bounded non-retirement primary selection, and real public startup rejection with claim-release fault. Original EPERM attribution and stopped-root restart remain separate gates.

Native executor diagnostic composition: real configured Root callback + foreign same-name teardown refusal regression preserves primary/retirement groups; no failed-full-root adoption or destructive cleanup enabled.

- Local public startup diagnostic boundary: separate source-owned primary/operation observations from outer scope retirement failures, preserving exact raw causes and withholding arbitrary message/output. Original host cause and process-group EPERM attribution require the next replay.

- Fixed-capacity recovery qualification: real Alchemy Image/Mount apply -> destroy -> new operational epoch -> reapply; retain keeps data and exact private receipt. Public API stopped-root/crash admission remains an independent implementation gap.

- Local missing-endpoint diagnostics: exact selected receiver identity beside its canonical slot; real child pre-listener regression. Full declared/issued correspondence and legacy issuance remain open.

- Local root readiness follow-up: real process provider and Alchemy complete-root regression with invocation-phase host endpoint; application apply stays pending until host Ready. Original scheduled/restart acceptance and endpoint-family issuance gaps remain open.

- Imported Local web receiver slots: preserve trusted discovered model exports in metadata projection and refuse missing Local endpoint lookups in new gateway builds. No environment defaults, inferred ports, routing change or private grant.

- Workflow endpoint follow-up: admitted-deadline/cancellation-bound actor-host liveness, single effect dispatch, and process-DAG validation independent of WorkflowGateway. Producer-derived agent/MCP and genuine query cycle coverage; processor/schedule missing endpoint metadata remains explicit.

- Local workflow actor endpoint: explicit invocation requirement phase through owning emitter/public bundle/reader; retain hard caller and ordinary endpoint edges, exact environment projection and startup-cycle refusal. Original admission/task/restart remains the acceptance gate.

- Owning readiness deadline: refuse successful headers/body/fence completion at or after expiry, preserve currentness precedence, and never begin a new expired probe.

- Remote host readiness: closed transport classes and safe endpoint comparison fields; align the parent probe with the existing one-second remote frontier without extending the startup deadline. Original receiver comparison/replay is still the acceptance gate.

- Native lakehouse artifact membership: publish explicit zero transactional database consumers at the owning emitter/public bundle; qualify public compile-to-reader and native controller paths with a missing-membership revert control. Original admission/startup remains the acceptance gate.

- Native Local public-helper identity effects: separate qualified/unqualified external callback roots and classify the supplied database dependency explicitly. Neutral worker-to-HTTP emission plus independent duplicate-binding/visibility revert controls; original consumer replay remains the acceptance gate.

## Selected assembly authority across isolated hosted discovery

The owned worker return path restores the genuine requested assembly profile in the compiler parent using current discovery provenance and exact plan/binding correspondence. Public Vite hosted generation can retain selected IdentityProvider constructor/callback authority; copied graphs and caller proofs remain unauthorized. No profile downgrade, in-process fallback or deployment authority transfer. Owning emitted-worker/private identity tests, both public Vite identity shapes, the31-test Vite adapter file and the native issuance gate pass. Removing parent restoration fails all3 new hosted cases and restores exact source. Exact pack/review and the original consumer build remain delivery gates.

## Named application-host remote readiness

Host readiness reports each remote health receiver name, exact target node/runtime workload identity, last HTTP status and observation age. Parent timeout diagnostics preserve a bounded scrubbed projection and support legacy name-only captured responses; raw URLs/errors are omitted. Declared receiver readiness resolves before the host startup permit, with a neutral six-child/four-permit regression. Readiness decisions and deadlines are unchanged. See docs/local-application-host-readiness.md; qualification and original replay remain gates.

## ApplicationHost aggregate readiness diagnostics

Generated host readiness includes local gateway/object readiness, remote dependency totals, pending count and first pending index. Its selected operation-authority phase/wait point is included when configured. The parent retains only closed flags, numbers and existing allowlisted phases; names, URLs and dependency errors are omitted. This reports completed responses and cannot expose a handler stalled before producing a response. Readiness decisions, checks, observation effects and deadlines are unchanged. Full emission/real-child and refusal controls remain qualification gates.

## Native Local reserved SignalStore database slot

The successor scopes APPLIK8S_SIGNAL_DATABASE_URL to a workflow artifact that declares its actual SignalStore database connection. It matches that exact scoped connection; signal-free workflows and hosts receive no alias and do not fail on multiple databases. Missing or conflicting declared binding refuses. This supersedes the earlier released projection that preferred stream consumers for all workflow/host workloads. No consumer membership, grant, resource or ambient database default is added. URI stays out of plans and is redacted as sensitive. Legacy/Kubernetes/AWS paths unchanged. See docs/local-native-signal-database-slot.md; original replay remains the delivery gate.

## Bounded generated JSON representation memo

Repeated exact JSON documents reuse the gzip9/sha256 emitted expression within a bounded compiler-process memo. Every call still serializes; emitted complete payload, digest/length checks and fresh runtime JSON.parse are unchanged. No callback/source proof or catalog authority is cached. Host policy: 64 entries / 8MiB logical UTF8 key+output, LRU and oversized/failure fallback. No original compile-time improvement claimed; see docs/generated-json-render-memo.md.

## Native keeper sustained-parent-stall watchdog

A private monotonic progress stamp and independent Worker watchdog stop renewal after a sustained parent event-loop stall. Default threshold 1200s, sampled at most every 1s; default 30s lease TTL and strict claim fence unchanged. Responsive long-lived API claims have no total-age cutoff. Privileged internal finite policy is captured before Worker startup; no app/HTTP/env override. Duplicate activation refuses before allocating a ticker. See docs/local-native-claim-keeper.md for pending heavy-host qualification and timing limits.

## Optional catalog snapshot failure fallback

If the optional preparation snapshot fails, staging/activation falls back once to the canonical locked transaction and authoritative reread. A private marker scopes the catch to that optional read; catalog validation, conflicts, locked reads and writes retain their exact failures. This supersedes the earlier deliberate snapshot-error refusal decision. Existing released tuples stay unchanged.

## Cold catalog preparation without advisory wait queues

PostgreSQL catalog staging/activation elects a writer with the existing canonical application lock; other starters poll committed state outside transactions. Locked candidate/active/predecessor reads use one statement, with compatibility/reference checks preserved. All catalog lock sites use pg_catalog-qualified functions. Existing equal-digest fast paths and numeric lock-key/holder correlation remain. The 30s host poll budget does not cancel in-flight SQL or bound writer/commit time. Original application readiness remains unqualified; see docs/local-application-lifetime-map.md.

## S1 native claim renewal qualification

Native Local operation renewal now runs on an internal prewarmed Worker while parent compilation blocks. The existing 30-second default TTL, exact-claim expiry/currentness fence and main-owned acquire/commit/release authority are unchanged. Check-specific numeric diagnostics and bounded keeper RPC/shutdown handling preserve all distinct failures. See `docs/local-native-claim-keeper.md`. Original application readiness and stopped-root recovery remain unqualified.

# applik8s Backlog

- [v0.9] Supported local execution bridges are preview/experimental rather than
  inherited stable package contracts. The complete local-postgres subpath,
  two compiler-root API bridges and local-framework-schema have explicit catalog
  classification, matching JSDoc and regressions; broader provider and lifecycle
  qualification remains separate.

## Native application lifecycle convergence

- [v0.9] Every generated runtime bundle is a compiled runtime: callback
  serialization its bundled modules repeat never resolves source dependencies
  or reads the authoring tree, which a packed worker does not have. A neutral
  regression packs each worker kind and starts it without the tree. See
  [the design](docs/compiled-callback-dependency-preparation.md).

- [v0.9] The optional PostgreSQL startup failure snapshot has a five-second
  aggregate host diagnostic budget, preserves its completed prefix on timeout,
  cancels only its own diagnostic SQL client and fences late custody returns.
  Durable private capture and original readiness remain separate work.

- [v0.9] Equal catalog preparation avoids exclusive locks via an optional
  consistent snapshot. A real 35-stager latency control passes; cold mutations
  still serialize and keep source/static authority checks. Original first
  Ready remains unproven. Advisory identity/holder correlation is bounded
  role-local metadata rather than a Node PID mapping.

- [v0.9] Native host startup admission bounds concurrent starts, keeps ready
  child ownership intact, and derives capped budgets from issued workload
  cardinality. Real 35-process measurement and full frozen qualification are
  pending the current consumer heavy-host release; original readiness remains
  the journey gate. Unique whole-module TypeScript erasure remains open.

- [v0.9] Completed catalog wait labels clear without affecting SQL or primary
  failures. This accepted diagnostic correction joins the next batch; durable
  private capture remains open; aggregate snapshot waiting is now bounded.

- [v0.9] Compiler callback metadata erasure and bounded exact-input syntax
  caching remove repeated startup transform work. Unique whole-module erasure,
  bundle parse size and original first-cycle cost still need attribution.
  No startup concurrency/deadline policy or shared catalog authority changed.

- [v0.9] Catalog preparation exposes exact passive await points. The owning
  process failure path adds a bounded restricted-role wait/lock snapshot before
  disposal; 24 real PostgreSQL stagers converge after a held advisory lock is
  released. Original-graph attribution and first Ready still require replay;
  no speculative pool/deadline/staggering change or stopped-root adoption.

- [v0.9] Reactive bundle layout keeps complete catalogs and provenance while
  limiting giant physical lines approximately. Local control refusals identify
  the workload without unresolved values; non-Local env projection and native
  schema timeout/currentness boundaries remain distinct. Original startup and
  service restart still gate journey advancement.

- [v0.9] Local reactive stream processor concurrency/maxAckPending compile from
  selected concrete deployment controls. Unresolved values refuse; other targets
  retain explicit env projection. Original startup and restart remain separately
  measured through the API-owned lifecycle.

- [v0.9] Shared PostgreSQL runtime DDL uses one schema-wide transaction lock and
  finite owner lock-wait policy across nineteen bootstrap boundaries. Actual
  store-constructor wire regressions cover overlap and independent namespaces.
  Real API-owned restricted PostgreSQL shared-lock/rollback/timeout proof passes
  in the neutral lifetime. Original startup/restart acceptance remains separate;
  no stopped-root adoption is enabled.

- [v0.9] Generated Node diagnostic transport correlates frames per launch,
  redacts complete declared Secret values before escaping controls, and scrubs
  quoted/nested credential keys, whole Authorization fields and text controls.
  Opaque value-shape classification is not claimed. Original worker causes and application
  startup acceptance remain to be proven by the next public lifecycle replay.
  The shared PostgreSQL bootstrap/finite lock-wait sweep is included in its own
  qualified successor; arbitrary-secret classification remains out of scope.

- [v0.9] S1-LAKEHOUSE-NATIVE-READINESS-PLACEMENT: the local publisher now has
  source-backed loopback readiness paired with local bytes and digest. Public
  compiler/inventory/placement and complete generated-source lifecycle controls
  cover readiness ordering, races and cleanup. Original published-record I/O,
  durable acknowledgement, API recovery and teardown qualification remain open.

- [v0.9] B03-LOCAL-POSTGRES-ACCESS: native admission accepts the exact normalized
  required RLS identity from public authoring. Neutral two-database contribution,
  graph-policy, migration emission and public controller controls preserve the
  scoped policy and separate physical/credential authority. Original released
  intake, startup, authenticated context and live tenant isolation remain open.

- [v0.9] B07 nested qualified browser composition: selected admission follows
  the genuine bound-provider dependency closure, preserving private constructor,
  operation and graph-edge identity. Flat top-level binding cardinality no longer
  discards inline dependencies. Native admission now names every selected private
  projection refusal and the dependency slot without exposing configuration.
  Generic private external constructor/configuration
  lowering, exact artifact intake and the original admission/startup remain open.

- [v0.9] B03-LOCAL-JETSTREAM-CAPACITY and native S3: explicit Local `1Gi`
  selects a fixed APFS image through the existing API root on Darwin/OrbStack.
  Backend ENOSPC and retained UUID probes pass; source custody, collision,
  activation and same-lifetime recovery controls are implemented. The existing
  operation claim now preserves image identity outside Alchemy's discarded
  retained row. Complete stopped-root API continuation, crash/lease-loss recovery,
  retained named-volume reactivation and API-owned overflow remain open;
  delete-policy bindings are single-use per operation and keep an anti-fresh
  identity receipt. Same-operation delete/re-provision is unsupported; the
  operator diagnosis preserves unknown custody without manual adoption.
  The neutral API lifecycle
  now passes event/object readback after HTTP, NATS, S3 and PostgreSQL restarts,
  source update and awaited teardown. Frozen artifact review and original
  consumer intake remain open. Keep unsupported authored `2Gi` refusal
  and distinguish nominal capacity from usable data bytes and reservation.

- [v0.9] S1-HTTP-GRACEFUL-HATCHET-DRAIN (Applik8s): measure generated HTTP
  SIGTERM exit with active workflow transports and API teardown escalation.
  The `15095aeb` neutral gateway-fetch fixture now measures cooperative SIGTERM
  exit at 101 ms and API teardown at 981 ms. Active direct-SDK transport retirement after
  cef71c37 and a synchronously blocked generated workload remain unqualified.
  The generic API-owned process provider now proves retirement of a real HTTP
  child that ignores SIGTERM, including exact PID/group absence after its
  unchanged 5000 ms escalation.
  Release event: real exit/stop timings and preserved process-group custody.

- [v0.9] Hatchet retained fresh-process admission safely refuses. Add an explicit
  retained admission/migration contract before permitting reuse; preserve data
  and key custody rather than regenerating or implicitly deleting them.

- [v0.9] Selected host namespace now reaches private identity database-consumer
  analysis and emitted resources consistently. The genuine Developer profile
  emission regression passes while foreign worker namespace refusal remains.

- [v0.9] Inferred native GET query receivers now receive the exact selected
  private identity configuration proof and declared identity workload membership.
  Neutral public API issuance is covered; original consumer startup remains open.
- [v0.9] Public native retained artifact budget reuses compiler policy with
  immutable host selection and generation binding; default700MiB and measured
  refusal remain. The original 2 GiB consumer replay/startup is still a consumer gate.
- [v0.9] Native private configuration resolves declared scalar defaults through
  the exact selected runtime/file proof; missing required sources and optional
  absence without a default still refuse. Generic protected credentials remain open.
- [v0.9] B07 native browser composition: genuinely captured qualified identity
  callbacks and required typed private configuration now lower through the
  existing API compiler. Private generation files keep configuration outside
  child environments and diagnostic logs; same-issuer rotation and exact host
  reachability have neutral regressions. Optional settings without a default and generic
  private credential binding remain outside this subset. Exact frozen review,
  released-cohort original admission/startup, browser/session and bearer/grant
  qualification remain open; no journey stage is advanced by supplier tests.

- [v0.9] Native S3 review observations: the current store-wide admin credential
  grant and destructive `retention: 'delete'` behavior are explicit in the
  contract docs; duplicate AWS environment-name declarations are removed.
  Per-workload or per-bucket credential scope remains separate future work.

- [v0.9] External private-runtime admission now refuses a co-declared callable
  projection. Reachability preserves graph-only provider dependencies in their
  owning direction and leaves an empty provider mapping unchanged. Independent
  P2 dispositions have focused positive, negative and causal revert coverage.
  Future canonical cohort manifests capture and recheck source head/tree;
  previously reviewed manifests remain byte-preserved. Exact descendant review
  and original service qualification remain open.

- [v0.9] Native PostgreSQL admission now names missing authored context, image
  and physical identities before operation CAS or private artifact writes.
  The neutral issuer regression preserves complete bindings and unchanged
  refusal authority. Original consumer adoption still requires qualified
  concrete inputs; sized JetStream storage and identity run inputs remain open.

- [v0.9] Native local Hatchet stack lowering now joins the existing API-owned
  Alchemy root: independent operational PostgreSQL, retained volume, private
  network, pinned Lite engine, private tenant credentials, worker/gateway
  readiness and exact retained-identity recovery. Native listener placement
  covers schedule, HTTP, worker and framework authority processes together.
  Full local lifecycle, exact packed consumer intake and original service
  journeys require their own evidence; sized volumes and Kubernetes/EKS
  qualification remain open.

- [v0.9] Local provider admission projects literal callable-runtime environment
  and refuses Secret, volume, permission and unresolved bindings. Reachability
  pruning names omitted members; unreached infrastructure and retained/shared
  state remain refused. Agentic Start offers `localProviders.actorRuntime` and
  `localProviders.observability` before default binding. External public settings
  now preserve independent private-runtime completeness checks (S1-R2).
  Exact reviewed artifacts and original consumer startup remain open; identity
  connections require a genuine allocated issuer run, while Hatchet and reached
  AI gateway members still need their owning lowering or connection. Native
  unsized local S3 now has an API-owned SeaweedFS contributor, private credential
  capability, authenticated readiness and recovery wiring. Exact reviewed
  consumer intake remains open. Sized local S3 remains refused pending
  capacity-backed volume semantics; a selected `storageSize: '2Gi'`
  declaration is not admitted by this route.
- [v0.9] Journey step cancellation (G16): new callbacks are refused after run
  cancellation, including cancellation between queueing and entry. Neutral
  cancellation/control regressions cover the public SDK. Already running
  callbacks and committed effects are not interrupted or rolled back. Exact
  reviewed distribution and a consumer's original probe replay remain open.

- [v0.9] Built-web API lifetime: the bounded existing local-Docker fixture passes
  actual Vite SSR/page/authenticated gateway, process/database/broker recovery,
  web-only and authored-source updates, and awaited owned teardown. Discovery
  now selects the profile before host inference, health checks serialize with
  updates, and process attribute invalidation keeps its joined drain barrier.
  Review finding R1 (a1512982): compilation now keys on, emits and verifies one
  captured web snapshot against the issuer's cache identity; refused
  compilations are not cached. Interleaved-capture regressions pass.
  Original application and target-profile acceptance remain independent.
- [v0.9] Existing Celld operator selection: maintained Developer profiles accept
  an explicit typed actor implementation using the current external operator
  dependency. Exact digest-only image identities are preserved, and (review
  finding R2, a1512982) the external readiness observer now accepts them while
  owned installation keeps named references; immutable-image,
  UID/connection/current-generation readiness and lifecycle checks remain. No
  operator adoption, deletion or alternative assembly is introduced. Source
  controls pass; exact reviewed consumer intake and original public replay remain
  open.

- [v0.9] Portable Drizzle content identity: valid compiler migration artifacts
  became invalid after deployment serialization sorted journal-entry object
  keys. Both producer and validator now project the versioned entry field layout
  explicitly without changing released content digests or journal/source order.
  Canonical v5/v6 round trips, changed-value refusals and an inert whole semantic
  compiler fixture pass with owning types/lint. Read-only validation of an
  unchanged complete emitted application now passes; exact reviewed distribution,
  public Alchemy construction/plan and physical startup remain separate.

- [v0.9] Selected-profile runtime projection: generated private constructors
  require `APPLIK8S_PROFILE_VARIANT`, which was absent from the local process
  environment. Issued workload data now retains the selected plan profile and
  hydrates only that fixed slot, without ambient forwarding or another selector.
  Ten owning controls, three package typechecks and source/test lint pass;
  real constructor/public lifetime and whole-provider-set acceptance remain open.

- [v0.9] Original application compilation exposed valid private PostgreSQL
  consumer slots being rejected as foreign migration members. Migration ordering
  now recognizes only exact synthetic consumers derived by the selected
  connection planner, retains model/phase coverage checks, and isolates their
  prerequisites by physical implementation/configuration/runtime identity.
  Fabricated IDs, ordinary provider nodes, missing selection and duplicates
  remain rejected. Four selected source controls, source/test lint, compiler
  types and inventory pass; exact distribution and original-consumer rerun
  remain separate and pending.

- [v0.9] Built-web local startup: the host emitter previously omitted a host
  whenever a Vite server manifest existed, and the issuer later refused its
  missing artifact. A separate descendant now captures the actual server and
  browser build with relative layout intact, verifies inventory/file identities,
  and imports the actual server after startup verification. Web identity joins
  SQL identity in compiler/issuer cache invalidation. Identical server/browser
  inventory overlap is coalesced; conflicts, within-manifest duplicates, unsafe
  paths and nonregular files remain refused. Eleven owning artifact/maturity
  controls include a real Vite browser/SSR build and captured authored page/asset
  startup. Changed source/test lint, compiler/server types and inventory pass.
  Original final-output capture passes read-only; exact distribution, API-owned
  whole lifetime and original consumer startup remain open. No standalone server
  substitutes for the application.

- [v0.9] Original local startup exposed schedule-control emission incorrectly
  requiring a Kubernetes database Secret. Local emission now validates the
  schedule's existing selected PostgreSQL runtime slot; the API/Alchemy lifecycle
  must hydrate that slot. Kubernetes checks remain unchanged. The public-authoring
  compiler regression, owning compiler types and contract inventory pass;
  the original-consumer rerun remains pending. This does not qualify the complete
  selected provider set or scheduler restart behavior.

- [v0.9] Generated local HTTP startup reached restricted PostgreSQL readiness
  but failed on absent framework authority tables. Framework-only initialization
  now reuses the ordered migration emitter's canonical SQL, under the same
  application claim and before process declaration. Claim-loss and error-retirement
  source controls pass; live route/update/restart/teardown qualification remains
  open. Do not change runtime schema verification into implicit migration or
  bypass application/retained-migration execution guards. See
  `docs/local-application-lifetime-map.md` for the compact owning call chain.
- [v0.9] Close the reproduced local reactive gateway lowering failure using its
  existing selected native PostgreSQL runtime output; preserve Kubernetes Secret
  projection enforcement for Kubernetes emission. Cover snapshots/SSE, commands,
  streams and analytical/search authority, then rerun the original public compile.
- [v0.9] Selected private identity gateway authoring and generated admission source
  controls pass. Exact artifact intake, original consumer compilation and real
  credential acceptance/denial remain open. A promoted model query declared against
  an installation-proxied database also exposed an independent authoring authority
  mismatch. The source correction validates and rebinds that same declared model
  without changing application syntax; original failure logs remain preserved.
- [v0.9] The full bounded reactive suite currently has 37 passing cases and one
  ordinary gateway bundle ceiling failure (649,237 bytes against 647,000). Keep
  the ceiling unchanged. A partial JSON-only schema entrypoint saved only 135
  bytes and was removed; do not add API surface or bypass validation for this.

- [v0.9] Close the reproduced managed-Drizzle compiler refusal through the existing
  selected executor: exact Kubernetes connection projection, ordered supplemental
  SQL, bounded genuine journal prefixes and complete lease-owned reconciliation.
  Local native v1alpha6 lowering and its persisted fresh-frontier adapter are
  implemented; retained activation stays refused. Neutral source/adapter controls
  are checkpoints; original application/database qualification remains open.
  Original public app:check and fresh-service
  migration/readback/restart are the required next outcomes, not journal bypass.

- [v0.9] Retain one selected Alchemy provider layer across fresh complete desired
  programs in the API-owned runtime; use its actual LocalProvider registry,
  planning, output hydration and dependency-ordered teardown rather than a
  parallel supervisor. Source integration/qualification is underway. Compiler
  process/argv/Secret lowering, API controller wiring and physical recovery remain
  required before activation; per-effect/finalizer fencing is still provider-owned.
  An internal managed-process LocalProvider now covers exact argument arrays,
  ephemeral allowlisted environment slots and bounded loopback readiness, using
  Alchemy's registry and scoped shutdown. Disposable real-process controls cover
  unchanged/update/crash/removal and readiness/authority failure. Compiler-issued
  declarations now join the same selected graph, and the API issuer inventories
  the actual generated HTTP workload; public startup remains unconnected.
  POSIX descendant drain/restart and
  upstream streaming diagnostic redaction have disposable-process controls.
  API controller lifetime/recovery, SQL-readiness and migration ordering, complete
  provider environment projection, web-host/operator workloads and original
  consumer qualification remain open; source controls are not profile acceptance.
  Native PostgreSQL execution now retains the selected Alchemy provider scope
  through every sibling apply and restricted SQL-readiness check, retiring it
  before its borrowed claim returns. The internal scope cannot replay its
  execution loop or fabricate a complete result. The finite dispatch still
  rejects generated application workloads until the live root is connected.
- [v0.9] Qualify the connected API-owned generated HTTP/native PostgreSQL
  lifetime: active claim and application-specific readiness, exact environment,
  complete-root source update, owned process/container restart and awaited
  Alchemy teardown. The real opt-in fixture must prove the generated route and
  exact resource cleanup; source state-machine cases are not a substitute.
  Preserve the provider-only READY refusal and ordered/retained migration guard.
- [v0.9] Qualify native PostgreSQL parameters in selected provider-private
  constructors through the shared compiler/runtime slot rather than Kubernetes
  Secret projection. Root and transitive constructors now have source lowering;
  neutral emission/slot regressions and original complete consumer compilation
  remain required. No private consumer patch or profile acceptance transfer.
- [v0.9] The API controller now registers accepted asynchronous steps before
  suspension, rejects new work during retirement and awaits in-flight execution
  plus atomic claim retirement before storage close. CLI shutdown awaits that
  completion, and original provider/close errors remain observable together.
  This repairs the existing finite controller's shutdown edge; a live session
  retaining the complete application root and its readiness gates is still open.
- [v0.9] The file-backed Alchemy store now bounds filenames for long canonical
  provider identities while retaining all previously writable short-key paths.
  Resource/action reopen, update, listing, identity mismatch and deletion controls
  cover the reproduced `ENAMETOOLONG` startup failure. This does not qualify the
  API's separate operational state or authorize retained-data migration.

- [v0.9] Close installed application discovery's relocated UMD/CommonJS require
  failure through the existing deployment-runtime Node vendor boundary. Preserve
  framework instance/callback capture and Node entrypoint selection. Qualify the
  exact compiler artifact through the original consumer discovery/build journey;
  source controls alone do not close whole-application lifecycle readiness.
  Preserve builtins, aliases, explicit externals and virtual namespaces before
  anchoring actual package files; qualify this in both authored discovery and
  deployed Node modules, including the emitted isolated worker.

- [v0.9] Join the operational handle's pending explicit renewal before claim
  release/storage close, sharing concurrent calls and refusing new authority
  during retirement. Source qualification/review and exact deployment-alchemy
  adoption remain separate; arbitrary detached provider/SQL work is not covered.
  Currentness checks must fence completion as well as entry so a pending store
  observation cannot grant authority after retirement begins.

- [v0.9] Apply reviewed failure-fidelity rules to the shared deployment lease
  runner as well as API atomic claims: falsy/synchronous renewal failure and
  all distinct operation/renewal/retirement causes, without releasing borrowed
  authority or replacing issued lease identities. Source qualification/review
  remains separate from persistent application lifecycle and artifact adoption.

- [v0.9] Converge admitted method execution on one private Alchemy runtime scope
  across awaited steps, with runner revocation, in-flight retirement and complete
  failure evidence before lease release. Owning source qualification is active.
  Persistent stack-provider reuse, compiler-owned process declarations and
  fenced application recovery/teardown remain required before public activation.

- [v0.9] API atomic claim retirement now serializes and joins renewal before
  releasing its epoch or disclosing success, including delayed/falsy renewal
  failures and every distinct combined operation/renewal/retirement failure.
  Complete authority tests,
  independent review and exact consumer qualification remain required; this
  does not enable whole-application startup or unknown-effect replay.

- [v0.9] Shared command/query/stream raw JSON parsing rejects duplicate decoded
  names before callbacks and bounds UTF-8/depth/streamed bytes/abort behavior.
  Source169-case compatibility/authority batch, owning types and frozen dependency
  dry-run pass. Exact reviewed package intake and original consumer wire replay
  remain required; no product-specific parser or financial effect is introduced.

- [v0.9] The private configured-controller dispatch handoff now uses the existing
  one atomic authority/borrowed lease with source-coordinate capture, setup
  cleanup and restart/unknown handling. Complete source safety/contracts and
  neutral-fixture batch113PASS/two existingSKIP; affected types pass.
- [v0.9] Keep public startup blocked until generic containers/volumes/processes
  and native providers all participate in that same API-owned lifecycle. Native
  provider readiness alone cannot grant a second supervisor lease; the real
  public command now explicitly refuses that handoff before provider reads.
  Owned local-S3 contribution/execution, retained migration, exact package
  consumer and physical original-application qualification remain open.

## S3 integrity qualification

- [v0.9] Qualify the byte-verified immutable retry and completion-receipt seam.
  Source now rejects forged matching SHA metadata through a conditional,
  constant-memory read/hash proof, with neutral collision, race, bounds and
  authority regressions. The 41-case source batch and affected S3 types pass,
  including pending/rejected cancellation after a known failure;
  complete independent source assessment,
  exact changed-artifact adoption and the original consumer journey; fixtures
  must not be relabeled as real retained-S3 or encrypted-provider qualification.

## Retained migration compatibility qualification

- [v0.9] Independently assess the corrected pre-dispatch lease checks and exact
  successor source, then qualify its changed artifacts and original application
  path. Genuine disposable clock-expiry/reopen controls deny pending source and
  acknowledgement effects; they do not substitute for real retained execution.
- [v0.9] Complete exact-consumer replay of the corrected disposable v5 execution
  path and sparse Drizzle journal admission. Keep source, package and retained
  provider execution evidence separate.
- [v0.9] Resolve ordered supplemental application SQL before framework policy
  verification without changing committed journal bytes or existing source/phase
  identities. The existing `afterFramework` lane cannot represent an interleaved
  pre-framework dependency; blanket phase relocation is not a supported repair.
  Source-only v6 capture/plan/artifact verification now represents that order
  without rewriting a journal or adding a public migration DSL. Its executor
  remains unconnected and must not fall through to ordinary psql execution.
  Source-only review corrections cover premature after-framework preparations
  and exact adoption-before-framework SQL barriers. Retain source review and
  actual execution qualification as distinct gates.
- [v0.9] Connect the existing selected managed PostgreSQL authority to retained
  execution only after its explicit source-boundary authorization is resolved;
  the current fail-closed compiler guard remains in place. No private retained
  execution is authorized by a source correction or disposable test.

## Release verification hygiene

- [v0.9] Generated container filenames now reuse validated lexical inputs rather
  than rereading caller paths. The 19-case container artifact suite and affected
  compiler types pass; independent source review and any actual changed-artifact
  build/runtime qualification remain distinct.

- [v0.9] Native read snapshots now recover schema-validated logical identities
  instead of asserting string participant references into Drizzle identity types.
  The numeric get/find/require regression, malformed-output controls and existing
  UUID/string behavior and accessor-backed snapshot coherence pass in the
  50-case source batch; affected types pass.
  Independent review, exact changed-package adoption and real-provider read
  qualification remain distinct requirements, not implied by these fixtures.

- [v0.9] Packed map metadata now carries its existing coupled internal contract;
  23 artifact/offline-runtime cases and compiler types pass, including no-map
  absence and map type relationships. Independent review and any new physical
  artifact qualification remain separate.

- [v0.9] Resolve the whole-tree typecast annotation audit's remaining 471 findings
  including inherited findings in the reactive source touched by these narrow corrections. No blanket file or checker
  waiver; justify or remove individual assertions through their owning contracts.
  Five unnecessary assertions have been removed using existing Vite,
  projection, normalized retry and provider-reference types. The executable
  JavaScript remains byte-identical; this does not close the remaining audit.
  A further ten assertions were removed at existing Vite caller and projection
  rebuild boundaries; eight were already covered by an existing test annotation,
  so only two affect the audit count. No annotation or checker was changed.
  The stream/model mutation join now validates its existing registered model,
  command transport and CRUD discriminator before emitting a typed graph binding,
  removing four assertions instead of trusting contradictory metadata.
  Selected-agent materialization now narrows its object output through the
  existing guard, removing three more assertions. Its 12 owning cases and
  affected types pass; independent source and changed-artifact qualification
  remain distinct. No arbitrary-input admission claim or checker waiver follows.
  Three redundant outer deployment-normalization assertions are also removed
  with byte-identical emitted JS and owning types passing. Their existing file
  annotation means zero audit-count reduction; generic reconstruction is not
  newly validated.
  Event/batch registrars now use the existing options/handler types directly,
  removing four further assertions with byte-identical emitted JS and owning
  types passing. Public generic overload erasure remains; no new validator or
  authority guarantee follows.
- [v0.9] Preserve the generated local-S3 failure while qualifying its actual
  selected lifecycle. Later native deployment assertions now continue without
  hiding that failure. The bounded full test requires the repository's existing
  6 GiB verification ceiling; default-heap failure is not a passing performance
  receipt. Qualify compilation and runtime footprint separately.

## Standalone declaration qualification

- [v0.9] Qualify public package declarations with their own declared dependencies,
  rather than relying on the complete cohort to hide missing type dependencies.
  Core declares its portable container-recipe dependency; compiler/kernel
  migration metadata shares the existing deployment-contract boundary. Preserve
  processor-runtime type compatibility and keep all migration authority in its
  existing runtime executor. The already accepted complete66 cohort remains a
  distinct immutable consumer intake while this cleanup is qualified.
  The real pruned declaration consumer additionally covers ordinary strict and
  exact-optional configurations, rejects explicit non-JSON undefined, and checks
  that the declared container-recipe leaf is actually required. Core object
  references remain SDK-independent; optional metadata preserves JSON constraints.

## Retained Drizzle migration adoption

- [v0.9 E0] Independently review, maintain, exact-consume, and exercise the
  selected retained-PostgreSQL migration path against the original application
  database. Source qualification now covers exact Drizzle v7 journal selection,
  versioned provenance, explicit complete-prefix adoption, selected-authority
  admission, mandatory re-observation, restart-safe phase convergence, source
  drift, and unknown-outcome refusal. The owning application must separately
  disposition supplemental root SQL and its rights authority, then prove the
  actual retained ledger, physical connection Secret, real PostgreSQL execution,
  restart recovery, and downstream acceptance; embedded tests perform no
  provider or database effects.

- [v0.9 E0] Qualify lease renewal loss through the actual selected migration
  provider: expiry must not admit another writer before physical SQL retirement,
  and the first renewal failure must survive later expiry diagnostics. Preserve
  the same lease's durable in-flight fence after unexpected process loss until
  qualified recovery establishes retirement; automatic timestamp takeover is
  unsupported. Retained execution presently admits password authentication
  with TLS/GSS disabled and a PostgreSQL 16+ libpq client. Encrypted connection
  support and process-loss recovery remain explicit qualification boundaries.

## Local IndexStore external binding qualification

Selected named readers must each retain their endpoint and credential authority; conventional projection/rebuild writers must use their declared provider and refuse ambiguity. Source qualification covers both provider orders, exact password sources, shared aliases and mixed owned/external caches.

Qualify external Valkey host/port/credential preservation through the selected public profile and generated projection/query/rebuild processes. The source correction must be independently reviewed, maintained and exact-consumed; selected physical availability, process replacement and the complete local Alchemy handoff remain open.

## Generated model protected delivery convergence

Qualify supplied authorization receipt preservation through source-bound send and execution using the owning durable carrier and kernel pre-commit gate. The real generated command transport/current-authority and selected-service journey remain required; receipt-free embedded proofs cannot satisfy those gates.

- [v0.9] Qualify and exact-consume generated model command source-scope ownership
  checks, including identical-name foreign applications and stale materialization
  after beforeCommit replacement. Source identity must authorize executable
  membership; serialized names or matching graph content are insufficient.
  Keep transport admission and selected database runtime qualification separate.

- [v0.9 E0] Maintain public qualified Drizzle query/GET tests for both managed and
  external selected databases and cross-namespace Secret denial in the existing
  bounded compiler gate. Carry the same authored selection through generated
  query execution, scoped reads and process replacement before F05 acceptance;
  compiler tests and embedded reopen alone do not close that path.

- [v0.9 E0] Integrate and exact-consume the generated processor shutdown correction:
  both termination signals must await the same command/relay/transport/authority
  drain, and joined relay heartbeats must not survive shutdown. This prerequisite
  needs independent source review and consumer replay; it does not close the
  separately required complete writer inventory, restart inhibitor, durable
  source fence or target activation for retained recovery.

- [v0.9 E0] Close concrete multi-database migration readiness through the owning
  compiler's emitted consumer and artifact membership. Qualify co-located
  workloads and required/independent authority Jobs without namespace-order
  inference; preserve the separate retained-writer quiescence and migration
  admission gates. Combined source review, exact artifacts and physical recovery
  remain required after the candidate owning projection tests.

- [v0.9] Review, maintain and exact-consume selected portable Drizzle query
  authority/digest lowering and GET receiver routing, then replay the original
  public selected-provider journey. Source/compile cases must retain explicit
  database/EventLog bindings, authored graph immutability and conflicting-source,
  digest and duplicate-route refusals. Compiler success does not prove generated
  migration/command/query/RLS execution or recovery after process replacement.

- [v0.9 E0] Complete the existing selected migration workload connection for the
  inert canonical participant, current administrative admission, retained
  source/fact/request correspondence and transactional retirement. Managed
  emission, actual held-fact relay exclusion and generated private request/row
  retirement now have embedded source proofs. Complete snapshot/afterFramework
  coverage, selected issuer/image execution and original consumer adoption remain
  distinct open gates. Preserve ordinary SQL/history and
  image identities; no duplicate migrator, issuer or bootstrap. Independent
  complete-range review, maintained receive, exact consumer/restart replay,
  real PostgreSQL concurrency and both-platform image execution remain open.
  The explicit `retained-snapshot-coverage.character.test.ts` probe traces the
  existing two-operation registration and committed two-row/foreign-scope source;
  its original one-operation RED is preserved. The explicit v2 operations-list
  and bounded mapping now emit one v4 complete-snapshot transaction with plain
  history archives and held facts. Finish the full refusal matrix/current types
  and inventory, and qualify structured same-transaction table retirement with
  exact intrinsic catalog dependencies, protected native tables, atomic RESTRICT
  drops and fresh-authority archived reopen. Row/snapshot markers are not
  arbitrary afterFramework SQL authority. Physical writer stop/drain must precede
  any live recovery; the current Job does not establish that orchestration gate.

- [v0.9] Qualify and independently review current assembly-plan admission through
  the existing disposable PostgreSQL boundary, then maintain/exact-consume and
  replay its original migration journey. Reuse one private owner/generation
  registry; preserve legacy profile compatibility and pre-allocation refusals.
  Complete-range successor review must cover both-direction graph/composition
  generation revocation, restored-byte siblings and generated public inventory.
  Embedded SQL evidence does not close service/process or retained-state gates.

- [v0.9 E0] Preserve the maintained native migration compiler/artifact path;
  the local public pipeline checks exact emitted artifact readback. Close
  admitted provider execution and retained handoff without rebuilding lowering
  from the historical extraction proposal.

- [v0.9] Exact-consume the Agentic Starter ordered-migration authoring type
  through its existing database binding and replay the public application check.
  Representative nonempty conversion and physical recovery remain distinct
  acceptance gates; accepting a declaration does not execute its SQL.

- [v0.9] Qualify, review, receive and exact-consume Celld selected ObjectStorage
  alias authority, then replay the original public plan. Source regressions must
  preserve literal/deferred configuration provenance and reject conflicting or
  unauthored sharing; they do not establish physical fleet readiness or recovery.

- [v0.9] Exact-consume SMTP10.0.12 and replay the consumer security gate and
  notification journey. Neutral dependency regressions cover quoted-recipient
  envelope comments and bounded free-text parsing. This scoped repair does not
  close other workspace advisories, live acknowledgement or durable recovery.

- [v0.9] Review, maintain and exact-consume the optional ordered committed-SQL
  `migrations.afterFramework` lane. Preserve ordinary migration bytes and history,
  selected database authority and one existing lease/executor; qualify phase
  conflicts, immutable preparation/retry and atomic converted rows/history on
  real PostgreSQL before claiming recovery or retained migration acceptance.

- [v0.9] Independently review, maintain, pack and exact-consume typed JetStream
  server configuration. `EventLog.jetStream({ servers })` now accepts the
  existing required `config.env(...)` string source, retains it in the
  implementation plan, resolves it only through selected-graph configuration
  and rejects missing or non-string sources. Constructor, raw/default and
  profile admission share one structural contract; selected profiles preserve
  the exact active ordered array in the command-processor runtime. Preserve
  symbolic installation references for TypeKro, reject them at direct/local
  process boundaries until resolved (including generated publisher/processor
  and lakehouse readers, direct environment/default arrays and native Stream
  concrete connection validation), and never replace `provision: false` with
  a supervisor-owned NATS container. Source qualification does not establish an
  external NATS connection, application-owned stream lifecycle or consumer
  replay.

- [v0.9] Review, maintain and exact-consume workflow selected-profile
  convergence. A workflow worker whose private provider effects are already
  bound by trusted application assembly authority must project that exact
  profile through WorkflowEngine, callable-provider selection and callable
  runtime lowering. Dynamic graphs retain their schema selectors; missing,
  mismatched or incompatible authority fails closed. Source qualification does
  not close exact artifact adoption or the original consumer replay.

- [v0.9 E0] Consume the reviewed Agentic Start local object-storage binding
  on an exact cohort, then qualify an application-selected existing S3
  connection with its credentials, actor state and generated service path.
  Keep local Alchemy lifecycle and retained migration open until their separate
  authority and physical recovery gates pass.

- [v0.9] Receive the independently reviewed compiler WIT handoff correction,
  produce one coherent exact cohort and replay the original external consumer
  compile. The candidate preserves the emitted WIT path/digest and supplies its
  exact Node-read bytes to ComponentizeJS; source tests alone do not close exact
  artifact adoption or downstream compilation.
- [v0.9 E0] Review, integrate and consume the local external-S3 ownership
  correction on one exact maintained cohort. Prove declared connection and
  credential projection without implicit MinIO, required-source rejection and
  disabled-provider behavior. Complete owned local storage through the selected
  API-owned Alchemy graph and accepted retained handoff; raw supervisor graph
  compatibility and source projection tests do not close that lifecycle gate.
- [v0.9] Independently review, maintain and consume the deterministic
  native-operation test runtime, then replay the original application operation
  through the exact package. Its serialized transaction fixture proves
  application-function rollback, typed-event validation and replay-stable
  evaluation time; it does not close PostgreSQL, RLS, provider, restart or
  distributed delivery qualification.

- [v0.9] Notification requests now require trusted principal-scope RLS,
  enforce scope-local idempotency, expose only a redacted bounded status and
  recover an unretained provider receipt from a durable unknown-outcome fence
  using the exact stored delivery bytes. Existing consumers must complete the
  explicit retained-row scope migration, independent source review,
  maintained-line integration, exact cohort adoption and original restart/
  cleanup replay before this checkpoint is released.

- [v0.9] Ordinary native model edit handlers now receive immutable
  runtime-owned command identity, retry attempt and replay-stable evaluation
  time from the existing durable transaction kernel. Nested participant edits
  share that context; unmanaged callers fail closed and payloads cannot supply
  the clock. Complete independent review, maintained-line receipt, exact cohort
  consumption and original consumer replay before treating this source
  checkpoint as released.

- [v0.9 E0] Review and adopt the external-NATS/application-owned-Stream
  correction through the maintained line. Pack the exact Applik8s cohort, inject
  the existing installation through its typed physical connection binding, and
  replay create/readiness, concurrent reconcile, service restart, retained
  compatibility, and exact cleanup while preserving the foreign NATS server and
  unrelated streams. Source tests and a local demo do not close this gate.

- [v0.9 E0] Adopt verified published TypeKro0.43.0 from merged PR261 across
  all direct pins and optional operator peer metadata. Upstream source receive
  and publication are complete; exact Applik8s consumption remains open. Qualify
  public exports, direct/KRO planning and effect-time admission without a private
  adapter or duplicate provider. Complete source review, exact consumer adoption
  and original selected service/recovery replay; supplier CI alone is not E0.

- [v0.9 E0] Release and consume Vite's explicit typed configuration forwarding
  through the existing isolated compiler path. Replay the original selected
  consumer production build and preserve missing-input diagnostics, Secret
  references, profile authority and physical readiness/recovery gates.

- [v0.9 E0] Release and consume configured Ory issuer projection through the
  existing typed string binding. Replay the public compiler with injected
  connection parameters before selecting the real service identity. Preserve
  callbacks, canonical grants and owned/external lifecycle; source/compile
  evidence does not qualify browser readiness or separate-service recovery.

- [v0.9 E0] Release and consume explicit Developer identity selection through
  existing provider bindings. Qualify a real validating service connection with
  canonical OAuth client grants, shared resource-validator identity evidence,
  selected database authority and generated HTTP/runtime paths; do not simulate a token verifier or mint
  grants from OAuth scopes. Owned/injected lifecycle, revocation, outage and
  original separate-service write/read/restart remain distinct physical gates.
  The selected Ory Kubernetes runtime projection is a candidate repair: release
  its complete source bundle, consume exact artifacts and replay the original
  missing-binding boundary before physical credential qualification. Require an
  explicit typed issuer rather than inferring identity from service transport.

- [v0.9 E0] Consume required credential rejection through the exact Agentic
  runtime and rerun the original separate-service authentication boundary.
  Select a provider that actually validates the injected client credential;
  deterministic local admission cannot qualify a bearer connection. Public
  startup, durable write/read/restart and retained-state gates remain open.

- [v0.9 E0] Release selected-payment credential generation/placement and replay
  the original Developer deployment. Prove that local payments need no unused
  host credentials, disjoint binding keys stay confined to their consumers and
  generation/placement agree on the selected profile; then qualify physical service startup and generated durable
  writes. Other provider credential seams retain their own conformance gates.

- [v0.9 E0] Release and replay registry family discovery through the original
  owned-installation public plan. The storage-name collision must be corrected
  without admitting another live registry or weakening retained-state authority.
  Selected physical deployment and separate-service qualification remain open.

- [v0.9 E0] Consume configurable registry/owned Harbor origins through exact
  artifacts and the original public service deployment. Reuse typed string
  configuration and canonical origin validation; keep deployer addresses out of
  consumer source and preserve one installation authority. Source regressions do
  not close physical bootstrap, retained recovery or the separate-service journey.

- [v0.9 E0] Complete the owned Harbor bootstrap bundle. The candidate explicitly
  generates administrator/component credentials through retained Alchemy Secret
  resources and orders them before TypeKro Harbor. Qualify the token-inferred
  selected Rook bucket/credential dependency under the same graph, review the complete
  bundle, consume exact artifacts and rerun original service deployment/recovery.
  Candidate source tests do not close physical bootstrap, migration or J001.

- [v0.9 E0] Managed AI backend credential ownership: keep generated backend Secrets ordered before the selected gateway and out of application caller projections/bootstrap. Exact adoption and original public startup qualification remain open.

- [v0.9 E0] Consume selected AI credential projection through exact artifacts
  and the original separate-service startup. Compiler regressions reject
  unrelated installation Secret creation and preserve concrete model-specific
  runtime references. This closes no service, retained-migration or J001 gate;
  selected deployment output custody remains a separate open obligation.

- [v0.9 E0] Qualify physical Harbor publication/private pull through the
  existing probe using its supplied installation origin for the typed NodePort
  publisher. Preserve the node-address route only when no origin is supplied.
  Connection regressions pass; physical Ceph delivery and cleanup remain open.

- [v0.9 E0] Consume and qualify the CLI preliminary selected-profile discovery
  repair through exact downstream artifacts and the original full plans.
  The existing isolated discovery seam avoids a redundant operator compilation
  while preserving final production validation and retained authority.
  Full CLI performance, physical delivery/recovery and contributor-based
  convergence remain open; source routing checks do not close these gates.

- [v0.9 E0] Consume and physically qualify typed registry host configuration.
  Existing NodePort publish and endpoint/Harbor pull-host fields accept string
  configuration bindings through the selected implementation plan, preserving
  external installation authority and rejecting unresolved resolution. Inject
  the actual installation connection, then prove public publish by digest and
  private node pull. Source tests do not close connectivity or retained migration.

- [v0.9 E0] Qualify bounded deployment digest allocation through exact consumer
  artifacts and the original public Alchemy plan. Portable hashing now keeps
  retained digests with one byte buffer; independent vectors, Unicode/padding
  boundaries and a constrained Node heap regression cover the source repair.
  Consumer deployment and retained authority qualification remain open.

- [v0.9 E0] Qualify selected retained Rook claim lifecycle through exact
  downstream packages and TypeKro/Alchemy deployment, destroy and recovery.
  Public compiler regressions now cover explicit retain/delete and omitted
  legacy retention, including owned workload namespace protection. Physical
  Ceph readiness, original consumer read/write and retained adoption remain open.

- [v0.9 E0] Qualify the explicit Developer ObjectStorage selection through
  exact downstream artifacts and TypeKro/Alchemy. The maintained profile pack
  accepts a typed `developerObjects` implementation and shares it with Celld;
  Rook bucket/Secret readiness, application read/write, restart and retained
  storage adoption remain required. No disposable alternate S3 backend can
  close the selected Ceph gate.

- [v0.9 E0] Complete retained generation ownership for effectful deploy's
  configured output path. Default plan-only runs now use distinct owned
  retained directories, but deploy still recompiles into a reusable fixed
  directory and must preserve prior source/rollback evidence without counting
  stale generated workloads in the new inventory. Qualify the API-owned
  handoff and original exact-package consumer journey before closing E0.

- [v0.9 E0] Admission receipt refinement now signs provider-keyed protected
  live content and permits unrelated `resourceVersion` churn only when the
  protected content and every other observation field remain identical. Exact
  UID/resourceVersion target preconditions remain required. A separately
  validated first PVC binding checks the PV claim reference and pins PV UID;
  other controller changes still fail closed. The disposable Celld rerun still
  fences simultaneous ObjectStorage Deployment creation and PVC annotation
  progression. Reproduce that joint transition in a focused operation-host
  regression before changing the admission contract again. Retained migration and exact
  packed downstream qualification remain open.

- [v0.9 E0] The isolated TypeKro and Alchemy operation-host candidates now
  renew signed infrastructure observations and authorize a single-use transition
  at each direct Kubernetes write under one lease and receipt lock. Integrate the
  reviewed sources, consume exact packages, and prove physical apply, retry,
  delete and recovery on the selected retained path. Preflight or fixture passes
  do not close this gate.

- [v0.9 E0] Complete selected private-provider `config.env(...)` projection
  for managed Kubernetes HTTP and workflow workloads. The current compiler
  retains typed source references and validates required values at workload
  startup. The source now accepts an exact non-secret ConfigMap key projection
  on the existing typed binding, emits it in selected HTTP/workflow Deployment
  environment, and rejects required references with no Kubernetes projection
  before effects. It does not create or populate the referenced ConfigMap.
  Qualify the exact packed consumer with its TypeKro/Alchemy-owned or injected
  source, selected Secret and PostgreSQL dependencies plus process replacement;
  do not patch Pod environment variables by hand or assume the deployer
  process environment is inherited by a Kubernetes workload.

- [v0.9 E0] Qualify named module provider-private constructors through exact
  packed external-package consumption and generated HTTP/workflow execution.
  The source serializer now recovers a statically named function at the
  authored registrar callsite; package boundaries, runtime closure and the
  original consumer journey remain separate acceptance rungs.

- [v0.9 E0] Consume provider-private literal policy parameters through an exact
  packed acquisition consumer. Revalidate its public constructor signature,
  selected managed worker, admitted scoped evidence
  store, restart/replay and the original separate-service journey. Source
  serialization alone does not qualify direct acquisition or remove the consumer's
  callable compatibility facade.

- [v0.9 E0] Converge owned local and `aws-local` lifecycle on the accepted
  Alchemy `ApplicationPlan` boundary. The generic supervisor currently starts
  PostgreSQL, Valkey, NATS, MinIO, ClickHouse, Ory, telemetry, Hatchet,
  MiniStack, application hosts and workers with direct Docker/process effects.
  Inventory their retained identities and lower them into native or focused
  Alchemy resources with stable identities, dependency edges and typed
  endpoint/Secret bindings in the selected `ApplicationPlan`, under one
  API-owned operation epoch. Retire the parallel supervisor infrastructure
  graph; the supervisor serves only as the effect runner. AWS services inside
  MiniStack already have Alchemy resources; its owned host container needs
  the same graph/lifecycle treatment. Preserve external bindings as external and runtime jobs as
  application operations. The accepted local native-provider operation RFP
  still blocks effectful handoff until the persisted authority and exact
  released-v0.7.1 source fence/target activation are accepted. Do not wrap the
  existing independent supervisor lease or count a fresh environment as
  retained-state migration proof. Qualify plan graph, update/recovery/delete,
  process replacement and exact packed downstream journeys before E0 closure.
  The legacy local graph now records supervisor-owned nodes with
  `alchemy: false`; backend coverage rejects those nodes rather than claiming
  an Alchemy materializer. The selected contribution compiler now checks
  declared graph endpoints and exact output-binding edges before issuing
  execution requirements. Blocked API admission rejects native physical ID
  omissions or unexplained additions before CAS. Generic local contributors,
  the common API effect epoch and retained handoff remain open.

- [v0.9 E0] Pack and consume the reviewed composition-entrypoint bundler in
  a downstream application. A provider-author package that imports Applik8s previously ran as an
  external module beside a bundled framework copy, hiding its private
  implementation metadata during Alchemy plan evaluation. The source-neutral
  package regression now shares one framework instance; rerun the exact
  selected Starter plan and its provider worker, then the original
  separate-service journey. Preserve the framework's private metadata
  registry and exact profile-selected provider identity.

- [v0.9 E0] The opt-in managed Harbor probe automates a temporary private
  project and scoped robots and selects distinct builder/node endpoints, but
  retained OrbStack Harbor cannot publish blobs while its configured Rook RGW
  CephObjectStore and Service are absent. The guarded retained-block repair on
  2026-09-24 failed with `RETAINED_BACKING_FILE_MISSING` on both Job attempts;
  the bound PV still points to `/dev/loop61`. Do not create or format a new
  backing image as a retained repair. Inventory and reconcile the retained
  Rook platform under its source and deployment-state migration authority,
  then rerun the source-owned probe through immutable digest publication and
  private node pull. Pack the reviewed source and repeat against the selected
  product cohort. The accepted compact
  `ContainerRegistry.harbor({ installation, project, management })` form and
  typed TypeKro/external installation injections are already source-backed;
  Alchemy now rejects an owned Harbor installation edge whose TypeKro handle
  was not materialized, instead of planning its project without that dependency.
  The external installation's selected `externalReference` now passes Alchemy
  coverage only when its project consumes the exact installation, endpoint and
  administrator Secret references; it creates no installation lifecycle
  resource. The compiler now omits the redundant direct application edge from
  that reference while preserving installation-before-project order. Its public
  selected-graph and compiler regressions pass. A disposable TypeKro-owned
  Harbor fixture supplied the selected external installation binding; the
  complete Applik8s Alchemy graph published by digest and proved private node
  pull. Its disposable cleanup now compares the live Namespace UID with the
  exact TypeKro creation recorded in this run's Alchemy state and leaves
  unknown ownership untouched. Exact packed consumer adoption and retained
  Rook remain open; the isolated owned-installation result is recorded below.
  Qualify the production TLS, storage, database and cache path with exact
  packages and physical publish/pull before calling it deployable.

- [v0.9 E0] The isolated owned Harbor candidate passed the disposable selected
  Alchemy graph through a TypeKro HelmRelease, private project, immutable
  digest and private node pull. Review the source and receipt authority rule,
  integrate the accepted range into maintained TypeKro and Applik8s, pack exact
  artifacts, and rerun the consumer route on that cohort. Qualify retained
  Rook, production TLS and durable storage, AWS delivery and retained
  installation migration separately before claiming those profiles.

- [v0.9 E1] Pack the native Drizzle `pgPolicy(...)` migration audit, declare
  downstream application-owned public read/lock and search projection policies
  beside their models, and rerun its exact generated migration on a fresh
  PostgreSQL database. Then prove forced-RLS public/private isolation,
  selected Developer provider lifecycle, and the original separate-service
  product poll before accepting E1. Supplier source tests alone do not close
  these gates.

- [v0.9 E1] Consume the packed `application-queries` journey requirement in
  the product's read-only admitted-variant journey and prove its generated
  query client path. The native admission issuer, distinct rights database,
  retained migration, process replacement and browser readback still require
  physical E1 qualification.

- [v0.9 E0] Qualify the selected private provider dependency runtime from an
  exact packed consumer. Its canonical plan now carries bound and inline
  constructors, and generated HTTP/workflow workloads construct dependencies
  first with only declared operations. Source regressions cover typed authoring,
  current method lookup, Secret projection, generated HTTP emission and one
  unqualified constructor selected by separate named profile bindings. The
  legacy local supervisor now reports an error for a selected private runtime
  because it cannot project its credentials, configuration or PostgreSQL
  dependency; Kubernetes remains the qualified lowering. Complete the accepted
  API-owned Alchemy operation and typed local projection before claiming local
  support. Prove
  selected workload startup, per-call provider authority, restart, retained
  identity and the original downstream physical journey before acceptance.

- [v0.9 E0] CelldFleet CRD `v1alpha1-2` introduced both intended Kubernetes CEL
  rules, including runtime environment source exclusivity. The retained
  OrbStack CRD still advertises `v1alpha1-1` and has a different served schema;
  identify its exact source/lifecycle state and qualify the RFP's fenced
  retained migration before any adoption or operator apply. Source rendering
  and unit coverage do not establish live upgrade safety. The opt-in Kubernetes
  upgrade gate now shares the owned TypeKro operator CRD readiness check for
  the full served OpenAPI schema and Established/NamesAccepted conditions, so
  a matching revision label cannot hide drift. Readiness evaluator revision 2
  also rejects CRD scope, resource-name and status-subresource drift. External
  operator binding, retained migration and live recovery remain open.
  A selected Harbor registry host port is now accepted by the shared runtime
  and operator immutable-image contracts in CRD revision `v1alpha1-3`; physical
  digest publication, private node pull and retained CRD migration remain open.

- [v0.9 E0] Bounded Kubernetes observation through an injected proxy remains
  open: reuse a supported cancellable SDK handshake before enabling it. Current
  bounded clients reject proxyUrl before connecting; unbounded CLI routing stays
  unchanged. Do not replace the SDK proxy implementation or bypass the proxy.

- [v0.9 E0] Reconcile the preserved Celld profile-binding candidate onto the
  current maintained cohort. It implements `ActorRuntime.celld({ cluster,
  registry })` using selected ObjectStorage, cluster and registry dependencies,
  and an explicitly injected `CelldOperator.external(...)` with one shared
  read-only Alchemy readiness prerequisite. Existing UIDs, served schema,
  immutable image and controller readiness are verified through the selected
  operation-host connection; external lifecycle stays external. Historical
  candidate checks do not qualify this current source. Reprove public packed
  authoring, owned/external selected edges, admission and recovery on the current
  TypeKro line, then independently review, integrate and consume the exact cohort.
  Cross-cluster routing, artifact/conformance compatibility and physical fleet
  startup/recovery remain open. The retained `v1alpha1-1` installation still
  requires its exact source/state handoff; this candidate cannot bypass it.

- [v0.9 E0] Repack the source with actionable blocked-infrastructure
  discovery, consume it in the exact product cohort, and rerun the retained
  Celld operator plan. Inventory the incumbent source release, UIDs, state and
  compatibility before seeking migration authority; do not patch annotations
  or infer adoption from a ready operator.

- [v0.9 E0] The OrbStack local registry now fails closed during read-only
  deployment registry resolution for Kind or mixed-node clusters. Pack and
  consume the reviewed source downstream, rerun the selected Kubernetes plan,
  and prove actual image publication and node pull for each OCI/Harbor profile
  before physical or AWS qualification. Retained image identity migration is
  still required for an existing installation.

- [v0.9 E1] The generated native migration now preserves one compatible
  application-owned scoped RLS policy and rejects undeclared or incompatible
  policies before recording its framework digest. A downstream scoped journal
  previously produced two permissive policies per table. Source-neutral
  regressions and disposable PostgreSQL checks pass; repack the reviewed
  compiler and rerun the exact generated product migration, forced-RLS
  two-scope reads and retained-state inventory before E1 acceptance.

- [v0.9 E0] Profile `provide(...)` now derives the implementation from the
  object arm of a mixed legacy token contract. `IndexStore` and qualified
  `IndexStore` remain type-safe, and a mismatched Scheduler is rejected.
  Requalify the exact packed profile in downstream consumers; keep selected
  PostgreSQL lowering and retained migration gates independent.

- [v0.9 E1] Canonicalize HTTP(S) operator issuer URLs across bootstrap,
  revocation and break-glass so the grant's exact identity matches the
  provider-admitted session. The neutral CLI regression covers slash-equivalent
  URLs, opaque issuers and ambiguous URL rejection. Repack the reviewed source
  and repeat the generated PostgreSQL/Ory/NATS product journey with an issuer
  ending in `/` before marking downstream qualification complete.

- [v0.9 E0] Qualify the selected assembly private provider's literal profile
  environment and exact Secret/PostgreSQL mounts in packed HTTP
  planning and physical workload startup. Confirm inactive branches stay out
  of the workload and that identity consumes the same selected profile.

- [v0.9 E0] Qualify selected assembly authority through instance-spec
  materialization in exact packed downstream planning and managed
  provider execution. The instance supplies values; the assembly profile
  remains the sole optional selector. Retained-state migration and the
  original cross-service journey remain open.

- [v0.9 E0] Consume the token-matched private constructor implementation
  wrapper through a concrete downstream assembly profile. Verify its
  selected implementation, exact Secret/configuration/PostgreSQL provenance,
  managed callable operation and original cross-service journey from the
  packed source cohort. Retained-state migration remains an independent gate.

- [v0.9 E0] Move a downstream private provider constructor from legacy
  installation-discriminator selection to a concrete assembly-profile
  binding using its qualified primary PostgreSQL token. Verify selected plan,
  exact Secret/configuration provenance, callable operation, physical runtime
  access and original cross-service journey on an exact packed cohort.

- [v0.9 E0] Qualify Starter object-storage lakehouse publication/query against
  its provisioned S3-compatible provider, and establish a retained-data
  migration from earlier DuckDB state before claiming an upgrade.

- [v0.9 E0] Requalify runtime-only public gateway command-handler placement
  and credential projection from an exact packed consumer plan through the
  original gateway journey; retain physical runtime-access identity evidence.

- [v0.9 E0] Qualify a selected Kubernetes workflow
  gateway in exact packed downstream planning and physical provider
  readiness; preserve explicit local gateway operation in the local profile.

- [v0.9 E0] Consume the retained internal plan/deploy compilation fix as an
  exact packed downstream cohort; rerun selected provider plans,
  physical readiness, retained migration and original service journeys.

- [v0.9 E1] Protected generated query reads with provider-admitted trusted
  context previously failed on a forged live ArkType handle. Query, search and
  PostgreSQL generated bindings now use the portable schema-only contract with
  a neutral compiler regression. Exact packed consumer read, scoped RLS and
  retained-state migration qualification remain open until downstream reruns.

- [v0.9 E0] Source-attributed physical execution instances now partition a
  shared semantic query across distinct generated gateway artifacts. Neutral
  two-gateway, two-Secret and same-artifact reuse regressions pass without a
  second query authoring vocabulary. Exact downstream plan parity, emitted
  workload policy, package consumption, live provider readiness and the
  original service journey remain open until downstream evidence is recorded.

- [v0.9 E0] A selected downstream plan exposed a compiler/catalog mismatch:
  a runtime-only custom provider has no deployment contributor
  because it owns no infrastructure, but the compiler demanded a built-in
  registration. The source candidate now uses the exact selected declaration
  to keep such providers runtime-only; absent or declared-but-unavailable
  contributors still fail. Complete downstream planning, provider readiness,
  admitted provider evidence and original service journeys remain
  open until the reviewed package cohort is consumed.

- [v0.9 E0] Profile-scoped `provide(token, implementation)` derives its
  generic from the capability token. Qualified `application.inject`
  now joins the selected binding to native `database.bind`, promoted Drizzle
  models, selected managed CNPG TypeKro resources and trusted private worker
  constructors. Profiles without that qualified binding fail selected-plan
  compilation rather than borrowing the authoring fallback. This source was
  integrated into `maint/v0.9-e0` and its exact 66-package cohort consumed
  downstream. Still required: selected local provider lifecycle,
  retained-state migration, actual provider-backed SQL and the original
  two-service E0 journey.
  An isolated generated-model regression now authors the same qualified
  `application.inject` binding, preserves Drizzle table identity, selects the
  local provider and runs the emitted migration and command in the existing
  disposable runtime. The same authored table and `Parent.view` now select an
  explicitly injected external PostgreSQL provider with no owned resources.
  An opt-in OrbStack test now applies the emitted migration, runs the generated
  command processor and public query gateway against disposable PostgreSQL 16
  and JetStream, and proves one Parent/Child write after command replay. A
  constraint-failed command reaches the documented durable `processing_failed`
  result on replay and leaves neither row. The generated public query reads the
  successful row, and physical SQL verifies both rows retain exact values after
  PostgreSQL restart. Selected provider lifecycle,
  the product rights model, exact downstream consumption, the separate-service
  journey and retained migration remain open.

- [v0.9 E0] The selected Starter plan exposed a missing deployment contributor
  for `WorkflowGateway.local()`. Both concrete WorkflowGateway implementations
  now have runtime-only contributor registrations, with a target check that
  rejects local gateway authority on Kubernetes and Kubernetes gateway
  authority on local execution. The Starter profile still selects the local
  gateway while its product instance requests Kubernetes; its physical plan
  remains blocked pending a profile/provider decision and exact downstream
  qualification. A missing contributor or empty resource fragment is not
  evidence that the local supervisor's gateway credentials exist in-cluster.

- [v0.9 E0] Retained compiler packaging now stages and replaces only regular
  runtime payload/map/stub and debug archive/index members when a generated
  workload is rebuilt in the same output directory. A failed attempt's stale
  `.gz` or old staging file no longer produces `EEXIST` or becomes the new
  runtime; source and map digest checks and publication inventory remain in
  force. Neutral retry and symlink regressions pass. Exact downstream package
  consumption and the original selected-profile build retry remain required
  before this source correction is accepted; this does not qualify provider
  lifecycle or retained application-state migration.

- [v0.9 E0] The API-owned v0.7.1 applicability reader is pinned to release
  `3d482707`/tree `6bb855e` and reads only an API-owned sealed private copy,
  not mutable project pathnames. A manifest can name a default or alternate
  released `--out-dir`, but its completeness needs a separate offline capture
  receipt. A candidate requires the release-derived graph/stack key, exact
  identity registry and nonempty installation inventory; foreign/empty or
  uncertain copies deny. The nonsecret graph/identity/inventory assessment
  digest is persisted in the blocked migration and compared on every replay.
  All outcomes remain blocked and require accepted offline/quiescent transfer.
  No release-native Docker/SQL writer exists to check a new handoff epoch, and
  an absent snapshot is not fresh-state proof. Changed sealed snapshot bytes
  cannot silently preserve a prior blocked record; live released writers are
  not monitored by this copy. Still required: exact source package/evidence manifest,
  all legacy writer/process/lease drain and immutable state snapshot, physical
  daemon/container/volume/port inventory and collisions across context aliases,
  explicit owner acceptance of zero-writer interval/rollback, then a reviewed
  source-to-target activation protocol. No effectful borrowed API epoch,
  provider lifecycle/typed endpoint/Secret, or original two-PG journey follows
  from this inspection.

- [v0.9 E0] The blocked released-v0.7.1 authority contract now enumerates the
  old CLI groups including the top-level `applik8s test` arbitrary-Vitest-argument
  forwarding path, CLI-to-Node child/runners, Alchemy lease/state/direct imports,
  direct CLI-library imports, service-manager, CI, shell and alternate-install
  copies. It rejects any incomplete all-invoker/capability proposal and returns
  `EXTERNAL_OS_AUTHORITY_REQUIRED` even for a structurally complete one. This
  records the source/authority proof: source cannot authenticate installed
  directory/dependency/SLSA provenance, exclude same-UID writers or attest OS
  restart denial. A separately accepted privileged OS boundary or
  operator-observed quiescent authority must issue the real receipt, preserve
  failure/unknown recovery, and be independently reviewed before source/target
  activation; no wrapper, pid lock, chmod, environment flag or target row is a
  substitute.

- [v0.9 E0] C1791 continues the accepted blocked API selection/store slice
  with an API-owned compiler issuer: direct authored entrypoint discovery in
  a terminating worker, original+resolved selected graphs, exact profile plan,
  generated source-bundle digest, complete native requirements/sibling aliases,
  physical claims and generated/environment Secret-source identifiers. The API
  constructor cannot accept a caller callback or serialized request plan;
  changed source/profile/configuration/Secret/alias/physical selection denies
  blocked replay. The maintained native contributor moved from CLI to
  deployment-alchemy (CLI re-export only). No public route/effect/borrowed epoch
  is enabled. Independent review/maintained receive, released-v0.7.1 native
  source applicability/receipt/fence/activation, actual daemon observation,
  all generic/native siblings, exact pack and original JourneyResults remain
  release blockers. A built external consumer service still exits pre-listen on a
  missing `APPLIK8S_DATABASE_APPLICATION_URL` under its selected managed
  database profile; this is unresolved E0 provider lifecycle/runtime
  projection, not an ambient owner Secret and not fixed by blocked issuance.

- [v0.9 E0] C1790 adds a source-owned API-host blocked admission adapter over
  deployment-alchemy's canonical operational SQLite lease and record CAS.
  First admission requires an empty deployment, conflicting live writer or
  stale CAS fails, and exact blocked replay survives restart without a borrowed
  active epoch. This is not trusted compiler issuance or API routing: move the
  full authored selected graph/profile/plan/requirements/alias recapture from
  the CLI into the API's compiler-owned capability, then independently accept
  exact released-v0.7.1 native source applicability, receipt/fence, live
  observation and target activation before generic stop or native effects.
  Independent review, maintained receive, exact pack/consumer and original
  physical/product journeys remain open.

- [v0.9] The full-workspace typecheck debt inherited by E0 source-union
  rehearsal is repaired in owning source and neutral fixtures. The unfiltered
  `bun run typecheck` (68 packages, four script shards, root configs) is a
  guarded receive prerequisite, not a substitute for retained migration,
  source-clean artifact consumption or the original physical/product journey.
  The public local two-provider route remains `LOCAL_PROVIDER_UNRESOLVED`.

- [v0.9] C1611 composes the received internal volume claim with the current
  selected concrete image/name/port profile contract. A separate read-only,
  in-process cohort SQL observer checks exact retained Docker identities,
  private artifact paths and restricted role flags on every sibling before
  returning only a typed non-secret loopback endpoint/role observation. This
  does not certify application RLS policies, issue runtime Secrets or grant a
  public provider launch. Complete source-authorized private materialization,
  cross-writer name/port ownership, crash recovery and released-v0.7.1
  retained-state migration still block the original two-PG public journey.

- [v0.9] Native Docker volume creation now carries a persisted sibling claim
  nonce and per-implementation/name derived internal Docker label. The fenced
  service verifies that label after Docker's idempotent create, before Alchemy
  can attach any container, rejecting a competing writer's occupied volume;
  retained volume removal is forbidden in this fresh source path. Docker
  container name/create and published-port start failures retain the durable
  unknown-effect frontier rather than authorizing adoption. This is not an
  atomic reservation of *all* physical names/ports, not a recovery grant, and
  public two-PG CLI still lacks selected explicit port/credential/typed
  endpoint/Secret/SQL readiness and released-state migration authority.

- [v0.9] Native local PostgreSQL concrete profile bindings can now author an
  exact public Docker container/retained-volume name and host port. Compiler-
  selected graph/plan cohort preparation requires that exact declaration,
  rejects arbitrary physical substitutions and sibling host-port collisions
  even across logical context aliases. A selected pinned image declaration is
  now required for this internal handoff. This is not a daemon reservation or
  public Docker grant. E0 still needs source-owned resolution of typed
  image/context references and private Secret/bootstrap materialization,
  typed endpoint/restricted SQL/RLS
  readiness, atomic cross-writer physical ownership and v0.7.1 retained
  migration. Public two-PG CLI remains LOCAL_PROVIDER_UNRESOLVED.

- [v0.9] C1593 closes the compiler-issued-but-unselected native effect path:
  exact graph/profile native provider nodes and every selected binding must
  cover exactly the plan implementations, with aliases permitted. An in-process
  source preflight handoff is required at the Alchemy effect entry alongside
  compiler-issued requirements; zero/missing/foreign bindings fail before
  lease/state/Docker. Public CLI remains fail-closed, and atomic cross-writer
  physical claims, typed endpoint/Secret, restricted SQL/RLS and released
  retained-state migration remain separate E0 gates.

- [v0.9] C1587 corrects the internal native effect callsite's apparent
  requirements completeness: caller-recomputed digests are not compiler
  issuance. Require the exact in-process compiler-issued frozen artifact,
  selected source plan, native contributor/readiness contract, canonical
  phases/IDs, owned-node coverage and readiness-after-apply prerequisites
  before lease/state/Docker. Serialization requires recompile, not silent
  adoption. Public CLI binding, atomic physical claims, SQL/RLS/typed endpoint
  and released retained-state migration remain open.

- [v0.9] C1579's internal native Alchemy callsite borrows the sibling
  execution lease and checks its current epoch at every Docker service effect
  beneath the actual Volume/Container providers, including replacement and
  deletion, with before/after checks around private file creation and bridge
  repair. It matches compiler requirement/contribution digests before work.
  Public activation remains blocked on atomic foreign-volume/port admission,
  typed endpoint/Secret and restricted SQL/RLS readiness, released-v0.7.1
  state/writer transfer and the original two-PostgreSQL process journey.
  An effect-pending crash or stale post-effect epoch must be explicitly
  reconciled, never silently replayed.

- [v0.9] Native local PostgreSQL public execution remains open: bind selected
  implementation contributions to one leased operation host with exact daemon
  identity, reserved port/private artifacts, Alchemy state, restricted SQL
  readiness, endpoint projection, retained identity receipts and fenced
  migration/recovery. Read-only selection and Docker observations are not grants.

- [v0.9] C1534's independently accepted source adds lossless, per-workload retained Node runtime and
  diagnostic packaging under the unchanged 700 MiB output guard. Each OCI
  context independently carries a digest/length-checked compressed original
  module and map; an offline debug capsule indexes exact generated source,
  non-runtime maps and build metadata. Ordinary non-retained emitter output
  remains readable. The reviewed source still needs guarded current-line union
  receive, exact supplier pack/consumer replay, and the original retained
  clean-room physical consumer journey; no E0/WV1 acceptance is inferred from source
  tests or a provisional product diagnostic alone.

- [v0.9] C1483 removes non-semantic agent output line wrapping to close the
  unchanged artifact budget without weakening named functions or telemetry.
  C1482's independent C1470 review also found strict whole-graph JSON
  snapshotting rejected valid optional provider metadata before selected
  connection checks; a connection-only graph projection plus still-canonical
  plan snapshot corrects this, with neutral and real Agentic Starter/Developer
  source tests. A legacy modular HTTP test fixture was migrated to an explicit
  local `TransactionalDatabase` binding; a null alias remains no alias, and
  no implicit database binding is restored.
  Both deltas need fresh independent review and guarded maintained receive;
  exact packed product/workflow journeys and retained physical proof remain
  separate gates.

- [v0.9] C1470 shares generated query execution authority across HTTP,
  workflow and agent emitters: internal inferred callback receivers outrank
  duplicate public publication without picking between competing internal
  receivers. It also carries selected assembly-binding provenance to local
  physical planning, preventing legacy profile metadata from re-selecting an
  already concrete provider. Original workflow and local consumer replays
  require the exact reviewed pack; no product workaround or local branch is
  inferred. Independent review and maintained receive remain open.

- [v0.9] C1470 validates every selected concrete profile's authored runtime
  connections before discovery/CLI generated output, including model-only and
  processor-bearing graphs. An unbound named database cannot be masked by an
  unrelated selected provider or by an emitter branch that does not lower its
  connection. Exact CLI/selected-source regressions and unchanged Starter
  positive are owner-local pending independent review/maintained receive and
  packed consumer replay. ArkType authoring/runtime module separation removes
  174,462 bytes from the positive agent worker without weakening RLS admission;
  its unchanged `<2,210,000` size gate still fails at 2,231,387 bytes, 21,387
  over budget. Do not raise that budget or claim artifact-size acceptance.

- [v0.9] C1455 completes the typed HTTP two-store fail-close for model-bearing
  routes: neither route A nor B can select admission receipt storage by its
  own effect; explicit identity or unique canonical authority remains required
  and projects both receipt and effect connections. New exact independent
  review, maintained receive, exact package and product replay are open.

- [v0.9] C1446 also corrects typed HTTP transactional authority for a
  model-free route across distinct physical PostgreSQL bindings. Neutral
  explicit-identity/canonical/one-store positive and ambiguous/missing negative
  coverage is source-local; independent semantic review, maintained receive,
  exact supplier pack and original product E1 replay remain open.

- [v0.9] The C1446 output-run correction extends exhaustive settlement to
  concurrent reactive artifacts, Job/managed-model/processor callback writes,
  schedule-control modules and ApplicationHost asset copies. A held host copy
  is a controlled fail-then-pass regression at the exact cleanup boundary.
  Independent review, guarded maintained receive, exact pack and the local
  product journey are open. The existing agent positive size budget remains
  non-green at 2,231,893 versus `<2,210,000` bytes on both the clean parent
  and corrected candidate; investigate that independent artifact-size debt
  without weakening its threshold as part of this settlement correction.

- [v0.9] Multi-workload function-native HTTP, MCP and AI agent emission wraps
  per-workload contract construction in settled async work, so a later
  synchronous rejection cannot leave an earlier emitter writing after the
  caller begins owned-run cleanup. Source tests cover held sibling emission,
  MCP/agent validation failures, asynchronous failure, healthy artifacts and
  marker-guarded cleanup. Independent review/maintained receive, exact package
  consumption and the original local journey remain open; other compiler
  fan-outs remain a separate audit boundary.

- [v0.9] The authoritative public `model()` options now expose the reviewed
  versioned scoped scalar identity policy, freeze its declaration metadata,
  and carry it through schema auto-promotion under `app.database.postgres`
  or profile-safe concrete `app.database.bind`. Neutral public-model tests
  require exact required RLS admission, emitted SQL, genuine generated
  beforeCommit/Audit participant, two registered same-opaque scopes,
  readback/replay/conflict and forged/direct-write negatives. This is source
  integration preparation; distinct review, maintained receive, exact pack,
  physical retained PostgreSQL migration and original product E1 remain open.

- [v0.9] Opt-in `applik8s.scopedScalarIdentity/v1alpha1` derives the native
  canonical scalar row/command key from a required trusted-context scope and
  separately persisted original opaque ID. The compiler/PGlite neutral
  same-opaque two-scope migration/participant/readback/replay/conflict and
  update/delete foreign-target checks are owner-local only. C1374 independently
  accepted the narrow source at e080; its replay above the maintained c6ce
  source-map line still requires distinct union review and guarded receive,
  exact pack, restricted physical PostgreSQL retained-data migration, and the
  original downstream E1 journey. The received source-map backlog record
  below remains an independent E0/output-budget gate.

- [v0.9] Selected-local managed EventLog/NATS now lowers its canonical typed
  provider binding to one retained owned provider resource, declared
  stream/consumer and exact value-less `managedPort` client endpoint. Plan
  validation checks the provider/container/port/endpoint identity and rejects
  an ambient literal, mismatched port or foreign owner; the native supervisor
  allocates the provider-owned loopback address under its lease, without
  caller NATS configuration or an independent target/installation selector.
  Neutral broad local-plan source tests must remain green. Exact provider,
  volume, endpoint and stream identities are retained in new source plans;
  persisted legacy target/sentinel state is only READ-only migration input.
  Versioned retained identity mapping, lifecycle fencing/adoption, interruption
  recovery and original owned PostgreSQL/NATS broker/readback/teardown journey
  remain separately required; an empty environment is not migration proof.
  Distinct source review, guarded receive, exact pack and original downstream
  consumer compatibility remain open.

- [v0.9] Profile-selected native model commands must name their EventLog
  through a concrete profile binding or an unconditional application binding.
  Graph selection rejects an implicit framework NATS default before Alchemy
  discovery; the missing/selected/unconditional source regression is retained.
  Audit other provider defaults under the accepted profile RFP, then qualify
  exact packed consumers and real broker publication/recovery without weakening
  retained migration.

- [v0.9] An injected NATS installation can now retain external server lifecycle
  while one selected application-owned Stream is admitted through compiler-issued
  graph/profile/apply/readiness requirements and executed by the maintained
  Alchemy boundary. Exact connection and Secret/key bindings remain effect-host
  data, retained ownership prevents cold adoption and foreign replacement
  deletion, and no TypeKro Stream is emitted for this route. Independent rereview,
  maintained receive, exact artifact consumption and physical create/restart/
  cleanup remain open. The supervisor-owned local NATS compatibility route is
  unchanged and explicitly does not establish local lifecycle convergence.

- [v0.9] Compiler-owned local processor artifacts now bind one exclusive
  supervisor reload identity to the exact managed JetStream provider and
  durable consumer. A live native session can join a privately minted owned
  PostgreSQL command/outbox delivery to its frozen named broker ack, stop and
  restart that bound process, then join a *second* committed event and require
  monotonic stream, consumer and both durable ack-floor sequences. Delivery
  proofs are invalid after changed plan/reconcile, lease/run or owned PG/NATS
  runtime generations, including a later restoration of the old plan digest;
  copied proofs, foreign consumers, unchanged consumer sequence and ambient
  endpoints cannot authorize continuation. This is an
  `owned-process-restart-and-transport-only` source observation: actual owned
  PostgreSQL/NATS/processor qualification, no replay/zero duplicates,
  generated ordinary query readback, numeric journey event revision and
  scoped same-event post-teardown absence remain **unverified**. Distinct
  final review, maintained receive, exact pack and original downstream
  consumer journey are still required; no synthetic `JourneyResult` is valid.

- [v0.9] Native owned local supervisor joins a committed PostgreSQL command
  inbox/result and event outbox envelope to the exact retained JetStream
  message bytes, provider-lowered event subject, `Nats-Msg-Id`, durable ack
  and consumer cursor. The caller's subject is only a checked comparison;
  the PostgreSQL outbox contract/partition and NATS publisher own lowering.
  This is an `outbox-to-transport-only` observation, not a complete journey
  delivery adapter. Numeric journey event-revision mapping, runtime-owned
  processor stop/restart and advanced cursor/no replay or duplicates, ordinary
  generated query readback and scoped PostgreSQL/NATS teardown absence, exact
  physical broker qualification, independent final source review, maintained
  receive, pack and original customer consumption remain open.

- [v0.9] Agentic Start's opt-in `localProviders.host` now types the concrete
  `ApplicationHost.managed(...)` provider instead of an assembly-resolved host
  binding. A cast-free local profile fixture checks PostgreSQL, JetStream,
  identity and host implementation identities without changing Starter or
  adding placement/target authority. Final independent review, maintained
  receive, exact package/product typecheck and native retained provider
  journey qualification remain open.

- [v0.9] Compiler workflow admission now distinguishes a selected target-free
  assembly profile from an installation discriminator. Assembly validation
  requires the concrete WorkflowEngine token key and worker Secret reference
  to match a trusted authored branch; forged credentials fail closed, while
  installation validation retains exact selected-variant matching. This is a
  generic authority correction only: no local workflow provider, target,
  placement, Secret, physical restart, readback or teardown qualification is
  claimed. Independent final review, maintained replay, exact pack/product
  consumption and the separate transport/application journey gates remain open.

- [v0.9] Profile-selected application builds omit optional handler maps only
  for the typed `local` assembly while normal/default builds preserve physical
  map artifacts and the unchanged 700 MiB retained-output guard. Complete
  independent source review, maintained receive/repack, exact product package
  consumption, same-application Vite artifact build, native dynamic port/lease
  and retained PostgreSQL/JetStream customer qualification before acceptance.
  Build-only bytes and a provider-graph selection are not physical proof.

- [v0.9] Local JetStream observation is now session-private, live-provider-
  bound and transport-only; the public forgeable registrar and arbitrary
  endpoint reader are not source contracts. Literal ambient endpoints and
  substituted/crafted disk state fail before broker connection. Separate
  provider/application evidence for command/outbox and payload causation,
  processor restart/replay, physical absence, independent review, maintained
  integration and packed retained qualification remain open.

- [v0.9] Provider lifecycle journeys now have ordered live delivery/restart and
  post-ordinary-readback scoped teardown receipts in maintained testing source,
  with exact run/lease/causation/cursor binding and neutral fail-closed tests.
  The legacy monolithic lifecycle record remains compatible but cannot qualify
  this temporal journey. Complete independent review, maintained-line source
  integration, exact package build/consumption, original application/provider
  qualification, and retained migration before release acceptance; source
  regressions alone do not prove physical provider absence.

- [v0.9] Compiler artifact inventory and budget enforcement now follow the
  selected output lifecycle. Retained output keeps the unchanged 700 MiB
  fail-closed publication budget; ephemeral qualification output is explicitly
  inventoried without being charged to the retained budget and is reclaimed on
  success or failure. Complete independent review, maintained receive, exact
  cohort repack, and unchanged downstream qualification remain open.

- [v0.9] Source-owned journeys now have a maintained `applicationClientJourneyAdapter(...)` binding
  for generated command/query clients, with explicit command/idempotency identity, durable observation,
  replay/conflict and lost-acknowledgement coverage, and fail-closed adapter capability blocking.
  Complete independent review, maintained-line integration, exact packed consumption, and the retained
  native-model consumer journey remain open.

- [v0.9] Compiler output roots now emit portable digest-backed artifact
  inventories, reject symlink/special-file contexts, preserve dispatcher input
  until consumer evidence exists, and enforce a measured logical retained-byte
  budget. Peak usage requires a lifecycle-boundary measurement design before
  release acceptance.

- [v0.9] Native `beforeCommit` callback closure capture now fails closed and
  generated command processors hydrate compiler-proven same-authority
  relational views inside the active transaction. Complete independent review,
  maintained-line integration, exact packed downstream consumption, and the
  retained Watchlist/Billing campaigns before release acceptance. Native,
  provider, browser and deployed-runtime qualification remain open.

- [v0.9] A current-generation Profile-authorized disposable PostgreSQL binding
  now supplies canonical authenticated public operations, durable receipt
  recovery, engine reopen, runtime-owned occurrence evidence, retained supported
  migrations and verified teardown for domain-neutral qualification journeys.
  Application handlers receive an expiring structured public-table capability;
  raw SQL and the elevated provider client never cross the handler boundary.
  A genuine child-process runtime and exact `pgcrypto` migration support remain
  open. Complete independent source review,
  maintained-line integration, exact package consumption and the original
  retained public consumer journey campaign before release acceptance.

- [v0.9] Candidate historical transport retains the actual Drizzle reader/dialect
  and restricted transaction, using maintained simple-query execution for unchanged
  parameter-free multi-command chunks and normal parameterized ledger queries.
  Actual SQL-error/private-schema regressions preserve pending rollback, original
  prefix and exact-byte recovery/reopen. Independent complete source review,
  maintained receive, coherent66 consumption and original replay remain required.
- [v0.9] Candidate custody successor rechecks observed historical ledger and
  adopted native prefix plus admitted target source/framework history before and
  after native transition SQL and on retained observation/reopen. Completed-target
  custody survives readiness revocation; rejected completion cannot become a
  lawful initial partial prefix. Actual contiguous partial/enum-preparation
  recovery remains supported without source/history repair. Genuine compiled
  pending-corruption/retry regressions retain partial committed effects without
  issuing successful completion. Complete-range rereview/maintained receive/exact
  whole-cohort consumer replay remain open.
- [v0.9] Candidate pre-native testing reuses that same private engine and pinned
  Drizzle protocol for explicit verified historical prefixes, observed-ledger
  evidence and atomic native-history adoption. Native generated handlers and
  completion receipts remain closed until the real complete transition; source,
  journal, authority and private-schema fences stay active. Restricted migration
  roles survive compiler commits; normal handlers cannot forge native history.
  Complete independent source review, maintained receive, coherent artifacts and
  original retained consumer replay. Physical PostgreSQL/locking/RLS, process
  restart, external ledger import and retained provider migration remain open.

- [v0.9] Exact Billing change and cancellation now bind caller-owned logical
  intent identity and expected subscription revision atomically with the frozen
  target and canonical payload. A new intent can repeat an earlier payload after
  a legitimate revision, while identical delivery recovers one provider effect
  and conflicting reuse fails before provider work. The `c742-v3` migration
  preserves pre-correction effects for authorized zero-replay recovery. Complete
  independent review, maintained receive, exact cohort repack/review, and the
  original retained product/provider campaigns before release acceptance.

- [v0.9] Exact Billing effects now use one production PostgreSQL transaction for
  subscription target/generation, owner/epoch claims, effect receipts and
  provider-event replacement. Recovery treats unstructured throws as unknown,
  current gateway authority can record an audited no-replay resolution, and the
  retained migration defers rather than clears live claims. Complete
  original-reviewer acceptance, maintained-line integration, exact package
  consumption and retained product/runtime qualification before release
  acceptance.

- [v0.9] Hosted public-surface materialization now retains function-native
  callback queries on their compiler-inferred generated-deployment receiver,
  including its namespace and top-level cursor Secret. Complete independent
  review, maintained-line integration, exact packed cohort consumption and the
  retained runtime journey before release acceptance.

- [v0.9] Explicit empty module schemas (`module(name, { schema: {} }, setup)`)
  now follow the callback-only inclusion path, preserving stable module identity
  without attempting empty native model or query-schema promotion. Complete
  independent review, maintained-line integration, and exact downstream
  consumer qualification before release acceptance.

- [v0.9] C585 corrects the C580 bootstrap review batch: callback-owned HTTP
  receivers retain their generated-deployment placement across re-exported
  handles, generated Vite paths refuse consumer-file collisions, failed writes
  preserve consumer data, and the first Nitro build observes revisions written
  after `configResolved`. Complete independent review and exact downstream
  consumer qualification before release acceptance.

- [v0.9] Fresh-consumer Vite facade bootstrap now discovers exported browser
  operations on the first clean build, keeps internal callback queries private,
  and invalidates stale generated and web-artifact state on every rebuild.
  Complete independent source review, maintained-line integration, exact packed
  downstream consumption, and browser/server development and production
  qualification before release acceptance. See
  `docs/vite-facade-bootstrap.md`.

- [v0.9] Agentic Starter selects a concrete DuckDB dataset/query pair and the
  generated Fetch host activates direct lakehouse implementations from typed
  provider identity. Complete independent source review, maintained-line
  integration, exact repack and retained local publication/query restart
  qualification before release acceptance. Developer, Dedicated and External
  remain closed until supplied with qualified Kubernetes lakehouse providers.

- [v0.9] Agentic inference Secret-key defaults now survive typed Application
  installation materialization for Developer, Dedicated and External profiles.
  Complete independent source review, maintained-line receiving, exact repack
  and both original consumer campaigns before release acceptance.

- [v0.9] Installation materialization now keeps canonical provider Profile
  provenance unchanged and derives the selected concrete branch only inside the
  current compiler-private grant. External WorkflowEngine token-key omission
  now preserves its authored `token` default through symbolic lowering, and
  generated preflight/worker resources retain the authenticated profile
  selection for Hatchet connection and Secret hydration. Complete independent security/architecture
  review, maintained-line integration, exact downstream package consumption and
  retained migration/runtime qualification before release acceptance.

- [v0.9] Selected-agent materialization separates executable concrete values
  from retained canonical profile policy, and private workflow callers resolve
  one exact concrete WorkflowGateway across qualified profile bindings. Complete
  independent security/architecture review, maintained integration, exact
  consumption in both original downstream consumer cohorts, and the original retained runtime
  journeys before release acceptance.

- [v0.9] WorkflowEngine Profile provenance is bound to module-private
  application-owner and compiler-discovery generations across workflow,
  managed-model, reactive, schedule and runtime-registration consumers. The
  physical compiler path retains canonical qualified provenance and binds each
  real Agentic plan's selected variant through subsequent graph projections;
  same-source recapture advances the private generation whenever canonical
  provenance changes and revokes every retained descendant from the old one.
  Complete independent source/security review, exact packed downstream
  consumption and the original retained runtime journeys before maintained
  release integration.

- [v0.9] Native command HTTP admission now classifies canonical and wrapped
  authentication rejections as `401 authentication_failed`, and authenticated
  no-grant decisions as `403 forbidden`, before durable command/model writes.
  Only trusted typed authentication/authority outcomes cross the boundary;
  copied codes, numeric status-only and unrelated failures remain `500 internal_error`.
  Complete
  maintained integration, packed consumer verification, and retained product
  denial rerun.

- [v0.9] Query subscription cancellation and replacement now preserve the
  gateway lease lifecycle across delayed admission and HTTP/SSE aborts, while
  retaining the shared per-principal budget of 20. The client carries
  `retryAfterSeconds` as structured metadata and honors it within its configured
  reconnect bound. Complete independent source review, maintained-line
  integration and retained packaged application qualification. See
  `docs/query-subscription-lifecycle.md`.

- [v0.9] Function-native workflows lowered through a single durable task now
  retain their explicit terminal-recovery contract in the authored graph and
  generated gateway. Complete the retained Hatchet retry journey proving the
  reviewed two-attempt policy survives a product-shaped build and restart.

- [v0.9] HTTP `workflowOrigins` now carries the origin route's exact generated
  workflow handle into lookup/recovery handlers, including direct, aliased and
  destructured context calls. Generated workflow wrappers resolve only through
  their registered `run` handle. Complete exact packed-consumer and retained
  Hatchet recovery qualification; an emitted source import is not a runtime
  workflow binding.

- [v0.9] Explicit root-workflow terminal recovery now preserves ordinary
  original-run replay while allowing one workflow-declared, replay-safe
  successor after provider-confirmed failure or timeout. Complete independent
  source and packed-consumer review plus retained Hatchet lost-ack, restart,
  partial-effect and cleanup qualification before treating this as a release
  recovery guarantee.

- [v0.9] Generated HTTP identity admission now shares the canonical authority
  path already used by the application fetch gateway, including persisted role
  bootstrap convergence and bounded authentication rejection. Complete exact
  packed-consumer qualification against a retained partial bootstrap, plus
  authenticated nonoperator denial with a safely distinct provider identity.

- [v0.9] Catalog migration now preserves active framework-managed role leases
  when a compiler ordinal change gives an authority-equivalent permission a new
  identifier. Successor resolution is confined to the lease's single active
  owning role; equivalent permissions in other roles do not broaden or block
  that migration. The same admitted identity receives newly declared role
  permissions. Admission also repairs the bounded partial state where the
  successor manifest persisted before its framework lease migrated, and
  re-pins an unchanged permission ID to the current catalog revision. Same-ID
  authority changes, ambiguous or broadened successors, and revoked leases
  remain fail closed. Complete exact packed-consumer retained-state qualification.

- [v0.9] Local structural reconciliation now accepts an exact same-identity
  retain-only transition, records detached volumes, and recovers interrupted
  removal across fenced lease generations without deleting data or restarting
  obsolete writers. Reset fails closed while a transition is pending. Complete the
  reviewed concrete-provider migration coordinator, exact packed consumption, and
  isolated retained-copy qualification before using it for an application
  migration. Detached-volume disposal remains a separate contract. See
  `docs/local-retain-only-transitions.md`.

- [v0.9] Bundled scope-bearing application models now opt into required PostgreSQL trusted-context
  access in their owning schemas, including `DataLifecycleRequest`. Native command initialization
  installs the admitted access value before the first RLS-checked insert; the model's `pending` database
  default remains fail closed outside that path. Complete exact packed-consumer qualification, retained
  migration, and application-owned account/workspace admission tests before treating an existing mixed
  database as protected.

- [v0.9] Packed profile discovery now uses the maintained generated-runtime module
  roots and the package-consumer gate exercises a canonical Starter plan. Retained
  provider migration and downstream stateful restart qualification remain separate.

- [v0.9] Canonical Start host capacity no longer depends on installation profile expressions. Preserve the documented defaults and binding identities; independently review, integrate, pack and requalify the original consumer. Other legacy configuration and retained migration remain open. See `docs/agentic-canonical-host-capacity.md`.

- [v0.9] Generated workloads now resolve compiler-owned dependencies from the nearest enclosing installed-package `node_modules`, including ordinary and Bun-isolated layouts. Linked external workspace hoists, application-first dependency precedence, canonical agent configuration/Secrets, exact packed consumption and the original downstream consumer compile remain open; see `docs/agent-canonical-configuration-gap.md`.

- [v0.9] Selected-agent execution configuration descriptor ordering and internal graph-selection inventory disposition are corrected. Independent source review, maintained adoption and original-consumer/runtime qualification remain open.

- [v0.9] Selected-agent canonical configuration emission is implemented for bounded external inference and supported named Kubernetes Secret projection. Native credential admission, broader provider forms, maintained-line adoption, exact packed original-consumer validation and retained migration remain open. See `docs/selected-agent-canonical-emission.md`.

- [v0.9] Selected-agent provenance compares installation-materialized expected provider configuration with the selected execution graph while retaining exact identity, endpoint/model and Secret checks. Independent review, maintained-line adoption, packed consumption and original-consumer rerun remain open.

- [v0.9] Profile-specific builds accept authored instance manifests through `applik8s build --instance <path>` so installation-bound values can be materialized before selected-agent provenance validation. Managed inference and packed consumer qualification remain open.

- [v0.9] Wire internal canonical private construction through selected constructor metadata and existing managed operation/access contracts. Selected HTTP/native and workflow callbacks can now declare a static callable leaf on a selected private provider; lowering invokes it only after the exact Secret/configuration/PostgreSQL constructor projection is ready and remains fail-closed on rotation or revocation. Compiler discovery preserves static `construct`/`validate` helper provenance from the named public registrar import, while unresolved or unsafe captures remain rejected. Host admission, canonical plan lifetime/shared-instance reuse, packed downstream qualification and original browser/deployed journeys remain open. See `docs/provider-private-construction-progress.md`.

- [v0.9] Qualify the managed SearXNG engine allowlist through the existing TypeKro direct binding and an installed managed-provider lifecycle, including a settings update and a search with the selected image. See `docs/web-search.md`.
- [v0.9] SearXNG transport observations distinguish local validation rejection from unknown dispatch and response receipt, without claiming deduplication or zero cost. Integrate qualified provider-call accounting and canonical private runtime authority; retain unknown outcomes across restart and avoid replay based on echoed IDs. See `docs/web-search.md`.

- [v0.9] Canonical implementation declarations retain immutable dependency records and operation/guarantee lists while preserving shared reference identity. Provider-private runtime construction must consume this canonical graph; extending the legacy installation-discriminator constructor path is not convergence. Runtime hydration, per-call authority and integrated research qualification remain open.

- Exact retained provider evidence inspection now combines read-only operation recovery, shared receipt-chain validation and current authority checks before disclosure. Use it for coordinator requirements; receipt success alone does not establish overall readiness, freshness or commit authority.

- Coordinator recovery can now read an exact retained provider operation without creating missing admission state. Use this for requirement evidence checks; absence/unknown remains incomplete, and changed plan/input/method bindings fail closed. Full fulfillment/commit verification remains open.

- Operational invocation snapshots selected input/result schema methods before callbacks, preventing validator replacement from manufacturing successful receipts. Preserve the fixed schema boundary through coordinator fulfillment and original recovery qualification.

- Native migration script/contract lowering now uses selected provider correspondence. Complete concrete provider psql dispatch, exact packed artifact qualification and original retained-state proof. The unchanged local-profile pipeline now reaches a separate command-processor Kubernetes projection gap; do not skip processors or migrations to claim starter acceptance.


- Selected-provider workload connection admission now preserves compiler database consumers and explicit environment groups, and selected `Database.postgres` materialization carries only the exact cluster/Secret name/key/namespace into provider-backed model, query and stream connection projections while retaining their declared environment names. An explicit reference must be a named Kubernetes v1 Secret; the managed cluster convention is used only when no reference is authored. The real HTTP-emitter/decoder/grouping regression passes, including changed-byte rejection; explicit empty execution membership is retained by both decoding and deployment artifact emission. Finish integrated execution-owned placement/projection, private provider environment collision checks, and packed starter qualification before accepting authoring/deployment gates.

- Restricted PostgreSQL role observation now has an exact-plan effect method and separate retained readiness-operation admission. Wire the qualified observation into complete provider readiness and canonical deployment dispatch; do not treat role evidence as schema/tenant-policy or deployment completion.

- Shared operational effect invocation now captures provider, lease, expected revision and authority callback before schema/authorization callbacks. Retain these execution boundaries when wiring provider readiness and canonical dispatch; original integrated recovery and coordinator completion remain open.

- PostgreSQL runtime now verifies restricted connected identity through read-only catalog queries, including membership and session-role checks. Integrate this evidence into native readiness under admitted endpoint/credential authority; application schema, ACL/RLS policy qualification and coordinator completion remain separate.

- Canonical method preparation now resolves all apply/readiness contracts against reviewed exact provider registrations before factory evaluation, with shared effect validation and immutable validated input. Connect prepared bindings to retained method admission, dependency fulfillment and coordinator commit; preparation is not authority or readiness evidence.

- Retained transition admission now requires the complete execution-requirements digest alongside application/implementation/physical artifacts. Bind qualified methods and durable fulfillment to this identity before coordinator completion; old records without this binding remain unchanged and require explicit recovery/migration.

- Profile connection replacement now covers Kubernetes-authored to local PostgreSQL and the reverse through exact binding identity and configuration digest. Physical credential projection and integrated deployment qualification remain required.

- [v0.9] Explicit provider connection mapping covers models, queries and streams, shared/aliased bindings and private-dependency isolation. Complete workload-bound endpoint/role/Secret admission and canonical CLI consumption; see `docs/provider-connection-mapping.md`.

- Complete execution-requirements artifact generation now preserves managed apply coverage, all implementation readiness gates and private dependency operations with exact artifact identity. Bind qualified methods and durable evidence to every requirement before coordinator commit; do not equate provider apply with deployment readiness.

- Operational observation reauthorizes terminal and newly persisted result disclosure and captures authority/provider state before awaits. Qualify coordinator recovery using this boundary; manifest completeness, commit/migration and canonical CLI remain open.

- [v0.9] Native PostgreSQL connection projection preserves the validated endpoint across credential I/O; regression reproduces and rejects caller-driven endpoint redirection. Full endpoint/role admission and canonical CLI qualification remain open.

- [v0.9] Native local PostgreSQL constructor/contribution and provider-referenced model connection declarations are implemented with focused tests. The public local supervisor now rejects a selected native binding with no operational lowering, including a no-consumer graph; complete canonical CLI orchestration of explicit context/image/port/credential authority, runtime endpoint/role projection, retained migration and final starter qualification before accepting application-authoring stabilization. See `docs/local-postgres-provider-integration.md`.
- [v0.9 E0] The private API-side local-native authority candidate now retains a versioned compiler-issued complete sibling/alias declaration under a blocked CAS admission, with exact replay, changed-request, discriminated generated/environment credential-source, globally unique loopback-port and same-context name/volume adversaries. Its selected graph also retains external typed bindings and readiness requirements without inventing local resources for them. This is not an active persisted operation lease, external readiness proof or source migration. Accept the single atomic API store/borrowed epoch and exact released-v0.7.1 native codec/receipt/source-fence/target-activation CAS before wiring generic or native effects; cross-context daemon observation, all sibling entrypoints, typed endpoint/role projection, independent review and original journeys remain open. See `docs/rfp-v09-local-native-supervisor-operation.md`.
- [v0.9] Native Docker PostgreSQL method now verifies exact container/volume/loopback network identity and expected mounts/sole published port after Alchemy apply and repairs only a detached implicit bridge on that same returned resource. Retained read-only authority observation also rejects extra configured/actual ports and mounts. The public selected contributor and supervisor still require one leased lifecycle owner, verified daemon identity across context aliases, endpoint/role projection, readiness and versioned retained migration; neither a direct native fixture nor a fresh test volume closes E0.
- [v0.9] The internal native PostgreSQL execution boundary now serializes a complete sibling set under one operational lease, records an irreversible unknown-effect frontier before each provider mutation, and re-observes actual daemon/container/volume/loopback identity before readiness and retained replay. Wire the canonical CLI's exact selected plan to this boundary, fenced native Alchemy effects, private artifact materialization, restricted SQL readiness and runtime projection; prove original public two-database/restart journey and released-source retained migration. Its injected unit evidence does not close E0.
- [v0.9] Selected native PostgreSQL cohort preparation now rejects omitted aliases and physical binding subsets/duplicates/foreign implementations and freezes exact contributor apply/readiness requirements. The real post-apply Docker bridge repair checks the lease before and after `network connect`. The remaining consequential blocker is per-command epoch fencing inside Alchemy Docker Volume/Container effects under the same sibling lease (not a second lease), plus crash-safe state/artifacts, restricted SQL/runtime projection and versioned retained transfer. Keep public CLI fail-closed until source and physical qualification exist.
- [v0.9 E0] Exact authored native PostgreSQL image/physical/config declarations now lower to the complete internal compiler-issued sibling cohort under an owned private artifact parent; selected administrator/runtime Secret references materialize only in fenced exclusive files, and Alchemy execution owns both apply and fixed restricted-role SQL readiness without caller callbacks. Next join this source-owned execution to public `dev` supervisor runtime/Secret endpoint projection under one operational authority, prove independent daemon/port and application RLS, then execute the original two-Postgres versioned journey and released-v0.7.1 retained migration. No original public or physical PASS is claimed by this internal join.

- [v0.9 E0] Local lifecycle convergence remains open for the full selected resource set: PostgreSQL, Valkey, NATS JetStream, MinIO, ClickHouse, Ory Kratos, OpenTelemetry, ClickStack, Hatchet and its database, the `aws-local` MiniStack host, and managed application/worker/resource-authority processes. `compileLocalSupervisorPlan` and its independent lease still own those effects and still accept `target`/`installationSpec`; the selected local Alchemy plan currently covers only compiler-issued contributions. Migrate the existing resources and retained identities to one API-owned Alchemy operation and graph under the accepted local-native handoff, then remove the competing supervisor resource plan and assembly vocabulary through the deployment-state migration contract. A native PostgreSQL fixture, an Alchemy projection, or legacy local startup cannot close this item; require exact selected-plan, recovery, packed-consumer and original journey evidence. See `docs/rfp-v09-local-native-supervisor-operation.md` and `docs/rfp-v09-profiles-and-concrete-provider-bindings.md`.

- [v0.9 E0] Released-v0.7.1 offline capture now has an internal, blocked-only complete-inventory proposal and explicit writer-family/drain/restart-inhibitor decision; caller declarations remain untrusted and cannot establish process isolation, a complete live source walk, source/physical receipt, or target activation. Implement and independently review a privileged/exclusive collector and durable zero-writer procedure across all default/alternate output roots, CLI/Node/direct-library/Alchemy siblings and failure recovery before any borrowed effect epoch. See `docs/rfp-v09-local-native-supervisor-operation.md`.

- [v0.9 E0] The read-only staged-source survey hashes every file under declared absolute package/state/output mappings, rejects unsealed/symlinked/partial inventories, and compares two observations without ever granting a source receipt. Its former caller-supplied expected package digest is superseded by the pinned signed registry anchor below. Supply a qualified exclusive launcher/OS snapshot plus durable all-invoker restart prevention/drain and physical observation; unchanged survey bytes are not an offline fence. No effects or target activation until separate review.

- [v0.9 E0] The exact released CLI npm registry ECDSA signature/key and SHA-512 SRI are pinned in source and checked against staged tarball bytes; caller-provided expected digests no longer authenticate the survey. Independently verify pinned registry/provenance metadata, all coordinated dependency/installed-directory/OCI bytes and an OS-enforced all-invoker binding. Released Node/direct-library children bypass a new CLI wrapper, so same-UID pid files/chmod/target CAS cannot supply source quiescence; choose a qualified exclusive launcher/OS snapshot or an accepted operator-observed offline shutdown before any source receipt/effect.

- Initial canonical transition admission retains exact artifact identities and survives lost acknowledgements. Fresh admission atomically refuses prior/concurrent state, including tombstones. Complete the coordinator commit/migration protocol and CLI integration; do not replace or delete unresolved transition records.

- React command/runtime mutation hook order, scope isolation and acknowledged-but-pending command status have owner-local browser regressions. Integrate the reviewed source and rerun consumer identity/recovery journeys before downstream acceptance; local observation cancellation does not cancel server effects. See docs/react-mutation-hooks.md.

- Operational method execution now consumes retained transition admission and binds input digests under the same lease. Canonical CLI must supply retained transition authority and use this path; qualify original-state recovery and mixed-provider execution before acceptance.

- Deployment-operation admission now retains one original effect identity per admitted transition/provider-operation slot. Connect the canonical transition coordinator and CLI to this primitive; never remint a transition after unknown outcomes. Retained migration and full recovery qualification remain open.

- Native PostgreSQL apply method binds one validated immutable physical contribution to the operational effect protocol and exact input digest, using shared authoring schemas. Qualify actual method execution/observation and transition-owned logical identity before canonical CLI admission; retries remain disabled without provider observation.

- Operational deployment method bridge now reuses the effect-receipt runner under a deployment lease, with explicit runtime configuration and authority/epoch checks around dispatch. Bind qualified provider methods and actual plan/migration admission before canonical CLI acceptance; no external fencing guarantee is implied.

- Native PostgreSQL materialization accepts the physical contributor output directly and rejects mismatched resources, policies, edges and claims before effects. Wire the adapter to canonical operational dispatch and admission; no CLI or retained migration acceptance is implied.

- Canonical physical contribution pass traverses resolved private/shared implementations once, preflights exact contributor/provider versions, preserves dependency operations and rejects missing/colliding physical claims. Wire the internal pass into canonical CLI/operational execution and cross-provider runtime admission; legacy target dispatch remains unqualified for that path.

- Native PostgreSQL now emits explicit volume/container contribution nodes and a retained-volume output dependency; native declaration IDs consume that plan. Connect these contributions to canonical recursive dispatch and operational graph coverage, then qualify retained migration and consumer admission.

- Canonical physical plan admission rejects externally owned implementations attributed to managed resources, including imported plans with matching contributor names or external observation facts. Per-implementation assembly and retained migration remain open.

- Capability effect-method exports remain preview across Core, Operations, deployment contracts and umbrella re-exports. Retain that disposition until canonical provider execution and live recovery/fencing qualification are complete.

- Coordinated compiler/runtime integration: captured service identity, authenticated native GET receivers, imported registrars, task-query credentials, typed authentication/authorization errors, verified workflow model scope, atomic native-edit lifecycle/no-op handling, shared query descriptors and pure search-runtime contracts are integrated together. Qualify the combined packed cohort and retained authenticated journeys; separate source receipts do not establish combined acceptance.

- Server-side original workflow result observation implemented in source; qualify exact packaged provider output, renewed/revoked authority, original preparation-to-child lookup, and maintained downstream adoption. This does not enable replay or recover legacy-unbound records.


- Original HTTP workflow lookup: typed origin references, preserved namespace,
  current authority and read-only observation implemented. Qualify discarded/lost
  responses, restart and isolation on exact services, then integrate downstream.
  Legacy reconciliation, child-attempt lineage and CAS recovery remain open.


- Workflow attempt observation: provider 404 no longer asserts an execution phase.
  Exact retained lookup distinguishes admitted intent from unavailable provider
  observation, and authenticated HTTP result polling preserves the verified
  `Admitted` lower bound through initial provider visibility lag. Qualify the actual
  Hatchet visibility-to-terminal-result path, real provider loss, public original-
  invocation lookup and safe retained recovery before exposing a retry action.


- Workflow child query scope: verify delivery integrity before deriving service
  scope, preserve child lineage and reject authority overrides. Qualify real
  Hatchet/query/PostgreSQL owner isolation, retries and legacy reconciliation.
  See [contract](docs/workflow-delivery-scope.md).


- HTTP workflow attachment: qualify original-owner reference hydration/result access
  after restart, foreign-owner denial and revocation; complete legacy reconciliation
  and original-invocation lookup before failed-attempt recovery acceptance.

- Workflow status: internal lookup preserves original intent and current authority
  without dispatch. Complete authored original-invocation lookup, provider attempt
  uncertainty/lineage and legacy reconciliation before recovery acceptance.


- Workflow retained intent: compare validated input and original admitted owner/scope before convergence. Compiler regressions are integrated; canonical retained-provider replay and legacy reconciliation remain open. See docs/workflow-admission-intent.md.

- v0.9 operational effect evidence: portable Core protocol and epoch/revision receipt storage implemented. New-attempt admission after proven absence requires the matching retryable provider contract, a fresh attempt ID and remaining attempt budget; reopening revalidates the same logical chain with that contract. Shared provider method definitions and internal invocation/observation runners validate input and evidence, check authority, and retain unknown/unrecorded outcomes without blind redispatch. Canonical invocation/plan integration, external provider qualification/idempotency and dependency fencing remain open.

- v0.9 native runtime connection: restricted Redacted connection projection and live Redacted state rejection implemented; reserved-character encoding and state regressions pass. The maintained client commits a native transaction, but external reconnection after reconciliation requires the upstream default-bridge repair and exact retained-fixture qualification. Canonical endpoint/consumer authority and physical graph wiring remain open.

- v0.9 native PostgreSQL artifacts: source-owned private creation/retained admission, concurrency and missing/unsafe artifact regressions, and actual native lifecycle qualified. Connect the materializer to canonical implementation identity, execution authority and runtime Secret projection. Partial creation requires explicit observed recovery; no silent regeneration or legacy supervisor extension.

- v0.9 native PostgreSQL runtime bootstrap: private-file role initialization and fresh-volume host SCRAM qualified with real native lifecycle. The original failed test volume also passes explicit authentication repair with its same container and data. Wire canonical configuration/Secret projections and migration authority; this fixture repair is not a production or original-application migration implementation.

- v0.9 operational Alchemy state: resource/output adapter and stale-write/delete regressions implemented. Qualify native lifecycle through this adapter, then complete canonical plan/identity wiring, bootstrap and retained migration.

- v0.9 canonical state commits: operational lease records use epoch/revision CAS and the shared credential guard. Wire actual plan/identity schemas and Alchemy resource-state lifecycle through the fenced boundary; retained migration and provider effects remain open.

- v0.9 operational lease integration: atomic epoch adapter uses the shared heartbeat runner with pre/post authority checks. Carry epochs into provider effect receipts and qualified lifecycle fencing; complete identity claims and retained migration before original deployment adoption.

- v0.9 atomic local lease storage: libSQL epoch/CAS primitive implemented with independent-connection and separate-process regressions. Integrate through canonical operation-wide leases, provider fencing and explicit retained-state migration; do not silently switch active JSON lease owners.

- v0.9 Alchemy lease expiry: expired renewal and malformed timestamp takeover regressions fixed. Qualify atomic heartbeat/release/takeover races and provider-operation fencing before canonical retained-state handoff acceptance.

- v0.9 operational deployment identity: internal application/name identity and shared lease typing implemented. Wire canonical plan persistence and identity claims through the existing migration/fencing contracts; do not adopt retained installation state by key derivation alone.

- v0.9 native local PostgreSQL: preserve server connection capacity through native Alchemy configuration and shared validation. Generic reset protects native authority/artifact/source custody and avoids recursive shared-root deletion. Native sibling apply now retains the admitted cohort prefix in one desired Alchemy root, with explicit API configuration/mode and context-qualified volume claims; real planner/inert controls and owning types pass. Canonical API-owned application/process reset/start/reconcile, retained migration and maintained deployed-cohort qualification remain required; these source corrections are not whole lifecycle completion.

- Provider-binding convergence: AI typed endpoint/model configuration now shares portable Core contracts; direct AI constructor registration now uses a shared Core declaration boundary; runtime projection, canonical local orchestration and retained prerelease-state migration remain open. See docs/provider-binding-local-convergence.md.

- v0.9 generated agent installation values: reuse the focused deployment materializer, preserve optional fields and lazy literal configuration; emitted bootstrap and original installed consumer qualification required.

- v0.9 local service port range: new allocations use bounded 20000–29999, outside
  observed default host/daemon ephemeral ranges. Verify exhaustion, reservations,
  installed supervisor and original retained consumer; preserve existing endpoints.
  Custom kernel ranges and remote Docker are not qualified by this default.

- v0.9 retained JetStream additive consumer evolution: implement same-durable
  filter updates with preflight, preserved cursors and pending work. Real owned
  NATS proof passes; exact packaged and original downstream qualification remain
  required. Narrowing, policy changes and skipped historical subjects need an
  explicit migration; do not delete/recreate or rename the durable.

- v0.9 Docker namespace bind recovery: same-container, same-port retries before
  first execution implemented; controlled and real daemon-side conflict proofs
  pass. Full package/supervisor and original retained consumer qualification remain
  required. Persistent occupied ports fail; no automatic remapping.

- v0.9 local port reservation lifecycle: source and loopback regressions implemented;
  native delayed Docker startup/reset qualified in the isolated lane. Complete
  fresh packaged-consumer and maintained-cohort qualification. Do not claim atomic
  socket handoff to Docker or silently remap occupied retained endpoints.

- v0.9 local subprocess error privacy: suppress arguments, stdin and raw output
  in failure diagnostics; verify child-process regression, supervisor lifecycle
  and final packaged consumer before maintained acceptance.

- Qualify bounded model lookahead through the original installed admission path.
  Owning native/JSONB PostgreSQL regressions retain the 101st matching record and
  reject larger requests; source-to-package adoption and failed-attempt recovery
  are separate obligations. See [native model bounds](docs/native-models-and-live-queries.md).

- Qualify control-flow factory capture on exact packed downstream artifacts:
  owning lexical and generated-handler tests protect the Acorn method-recognition
  repair; retained operator-start replay and governed execution remain open until
  the original separately deployed service passes. See
  [HTTP factory callbacks](docs/http-factory-callbacks.md).

- v0.9 starter test loading: generated Vitest configuration uses the maintained
  callback plugin with a direct dependency. Qualify a fresh generated consumer
  and its original application tests from packed artifacts before acceptance.

- Compiler-owned HTTP query namespace defaults: use the existing HTTP workload
  namespace resolver for inferred/private and generated/public receivers when
  application placement is omitted. Qualify the original packed starter; preserve
  explicit placement and cross-namespace Secret isolation.

- Modular HTTP query receiver identity: defer missing provider resolution until
  assembly profile selection for compiler-inferred receivers only. Source pipeline
  and fail-closed regressions pass; integrate, pack and rerun the original starter.

- Signal issuance bindings: maintained memory/PostgreSQL resolution and compiler
  metadata support are implemented. Qualify exact packed worker/gateway artifacts,
  authenticated current authority and managed restart in the downstream review
  journey before acceptance. See [signal bindings](docs/signal-action-bindings.md).

- Workflow caller authority: qualify original-caller direct/HTTP start and replay,
  managed child/schedule behavior, signed owner-scoped result/attach/cancel, typed
  review decisions, authority revocation and restart on exact installed artifacts.
  Authoring/gateway source regressions do not close this runtime gate. See
  [repair status](docs/workflow-start-admission-repair.md).

- Root JSON Schema identity: absolute fragment-free `$id` supported in the shared
  validator without weakening constraints or fetching schemas. Embedded resource
  resolution remains unsupported. Installed native HTTP query replay is pending.

- Callback spread dependencies: distinguish spread operands from member names and
  retain private helpers through generated native model policy emission. Qualify
  exact packed downstream workflow execution and maintained-line adoption.

- Attach-only Job dependencies: discovery retains the owning handle and modular
  compiler emission binds the remote controller. Qualify the original retained run,
  public result/cancellation and foreign-owner denials from exact packages.

- HTTP job initialization: construct route bindings after remote runtimes and
  admission codecs. Qualify emitted-process startup, exact packed public requests,
  stable readiness and maintained-line adoption.

- Local scheduled job dispatch: generated schedule-control endpoint dependencies
  reuse supervisor resolution and startup ordering. Compiler emission regression
  passes; qualify actual packed public dispatch/recovery and maintained integration.

- Local job assembly profiles: selected persistence and worker limits now reach
  generated controllers; real PostgreSQL worker recovery passes with a selected
  profile. Complete packed starter startup and maintained-line adoption.

- Stable finite-job intent: preserve old scope hashes and retained results while
  conflicting on context/authority rotation; PostgreSQL migration, concurrent schema
  startup and ambiguity regressions pass. Qualify exact packed worker upgrades,
  other providers and maintained-line integration before goal acceptance.

- Durable job claim serialization: prevent overlapping asynchronous drains from
  exceeding configured concurrency; deterministic regression passes. Complete
  installed-worker and maintained-line qualification. See
  [claim-loop repair](docs/job-worker-claim-serialization.md).

- Local finite jobs: artifact/supervisor wiring and caller-scoped controller actions
  implemented with source regressions. Complete cross-principal idempotency, actual
  generated-worker recovery/cancellation, packed starter acceptance and maintained
  integration before qualification. See [local job status](docs/local-finite-jobs.md).

- Typed HTTP native-query bridge: declared query graph bindings, bounded signed
  gateway delegation, inferred private receivers, independent cursor keys and original
  snapshot preservation implemented. Explicit entrypoint publication supersedes
  inferred placement while retaining private siblings. Complete
  owner regressions, exact installed consumer read/revocation, and maintained-line
  integration before claiming full acceptance.

- Installation schema output typing: preserve authored schemas while exposing
  validated object values to builder consumers and callbacks. Owner type/runtime
  regressions added; exact downstream adoption and source integration remain open.

- Context-independent command intent: atomic admission guard and native/compiler
  schema changes implemented, including pending legacy admissions and existing
  duplicates. Complete exact packaged replay, live views, rollback, and maintained
  development-line integration before accepting the authoring stabilization gates.

- Retired local credential retention: preserve private keys across plan changes
  without forwarding undeclared values; context-key mutation replay safety remains open.

- Owned PostgreSQL connection capacity: explicit provider/profile setting and
  local/CNPG projection added; actual server regression holds 105 restricted
  connections and retains configuration/data across restart. Downstream workload
  sizing, pool efficiency and integrated acceptance remain open.

- Local HTTP/reactive context scope: shared credential mapping and sibling
  isolation regression added; exact live-view and retained upgrade replay open.

- Local command caller event-log projection: exact workflow binding, unrelated
  provider exclusion and ambiguous ownership regressions added; consumer replay open.

- Retained local custom schemas: bootstrap-to-runtime ownership upgrade added with
  SQL data/sequence/view/restart coverage; exact installed original-consumer replay remains open.

- Supervised Vite listener: validated allocated IPv4/strict-port binding and real
  listener regressions added; downstream host/browser qualification remains open.

- Local runtime schema initialization: restricted-role namespace creation and
  restart regression added; exact-package original-consumer startup qualification remains open.

- Fresh AI consumer compatibility: source repair and a packed-install protocol gate added; maintained-line adoption and downstream application requalification remain open. See [the dependency contract](docs/ai-fresh-install-compatibility.md).

Last updated: 2026-09-02

- `[post-v0.7]` Add adapter-owned browser OAuth completion for provider-neutral
  Integration requests. Preserve the v0.7 safe intent/status model, keep
  credentials outside browser persistence, and hydrate provider-specific
  authorization only behind maintained adapters.

This backlog prioritizes correctness, excellence, and the public developer experience over feature completeness.

## v0.9 Semantic completion and 1.0-readiness program

- AWS platform CloudWatch selection renders the EKS add-on and the classified
  Envoy access-log path. Verify log and readiness metric delivery on staging.

- Native selection-backed view materialization repaired; exact-package snapshot,
  update/invalidation, rollback and nested transaction acceptance remains open.

- Explicit negative authentication contract added for typed/query HTTP;
  exact-package anonymous/invalid-session and full restart acceptance remain open.

- Profiled Agentic Ory optional authentication and unqualified identity binding
  resolution now have source regressions. Pack the exact compiler and Start
  artifacts into the original product query journey, prove signed-out and invalid
  session behavior, and retain cross-profile and restart qualification as open
  until those journeys pass.

- Global-default mixed PostgreSQL bindings now allow a missing trusted scope in
  the relational runtime while required defaults continue to fail. Verify an
  anonymous public read and denial of scoped rows under a non-superuser role
  against real PostgreSQL, then repack and consume the exact artifact.

- Generated authority startup now verifies migrated schema without runtime DDL;
  observation schema is included in compiled migrations. Qualify the original
  restricted-role journey and retained tables created under the prior runtime
  owner before accepting a migration or deployment.

- Hidden-target create identity conflict repaired with durable rejection; complete
  packaged cross-owner replay and restart acceptance remains open.

- Local host cold-start readiness allowance now covers bounded discovery and
  initial transforms; actual startup/memory/performance qualification remains open.

- Local runtime superuser RLS bypass repaired with separate credentials and
  idempotent role provisioning; exact-package owner isolation/restart acceptance remains open.

- Admission-only HTTP/host database projection repaired in compiler source;
  exact-package startup and authenticated runtime qualification remain open.

- Hosted public-surface materialization now preserves an authored query-only
  gateway's command isolation; model exports no longer migrate the full
  application command catalog onto that stable public identity. Exact-package
  downstream build and runtime qualification remain open.

- Native command retained-result admission race repaired using the processor
  admission contract. The public gateway now shares its retry-stable authorization
  evidence comparison, so a new gateway instance may reauthorize the same command ID
  while changed authority evidence still conflicts. Packaged changed-intent and
  cross-owner isolation acceptance remain open.

- Isolated Vite discovery has source implementation and worker lifecycle regressions;
  exact packed startup/memory qualification remains required. See
  [the discovery contract](docs/isolated-application-discovery.md).

- Typed HTTP provider-evidence context digest aligned with native command binding;
  exact-package authenticated write/isolation/restart acceptance remains open.

- Authored typed HTTP method/path forwarding and Start ownership repaired;
  exact-package authenticated create/read/RLS/restart acceptance remains open.

- Local supervisor/standalone-host loopback binding mismatch repaired; exact
  package starter HTTP/RLS/restart requalification remains open.

- Shared processor authoring removes eager handler scans; bounded graph-visit and
  connection rejection regressions cover the source repair. Packed downstream
  startup/memory requalification and maintained-line integration remain open.

- Local HTTP dependency/provider projection repaired with isolation regressions;
  integrated package and original HTTP/RLS/restart acceptance remain open. See
  [the projection contract](docs/local-http-provider-projection.md).

- Explicit developer inference factories now select the same concrete provider in
  compatibility and assembly profiles. Plan/configuration tests cover external local
  endpoints and rejected factories; actual worker/model-role qualification remains
  open. See [inference configuration](docs/agentic-inference-configuration.md).

- Done: publish builds record hash-only source, manifest, complete inherited
  compiler-config input and output
  provenance in every public package, and every package fails prepack when that
  receipt is missing or stale. A fresh installed domain-neutral callback fixture
  compiles through the public CLI, and exact installed Billing discovery retains
  its frozen minimal callback closure. Native/provider/browser/runtime modes
  remain separate qualification.

- Native model HTTP dependency catalog classification repaired; integrated exact
  package startup, authorization, RLS and restart requalification remain open.
  See [the authority contract](docs/native-model-http-authority.md).

- Generated agent/workflow health listener port overrides repaired; exact-package
  downstream aggregate readiness qualification remains required.

- Provider evidence now has an additive authoring and runtime admission path;
  real provider configuration projection and packaged session/authority-change
  acceptance remain open. See [identity evidence](docs/identity-provider-evidence.md).

- Local standalone ApplicationHost emission now bundles the maintained Fetch
  gateway and Node adapter. Exact packaged starter authentication, persistence,
  restart and deployment qualification remain open; see
  [the host contract](docs/local-standalone-application-host.md).

- Provider/profile compatibility: maintained identity and managed-host constructor
  metadata and public return types repaired; focused regression coverage passes.
  Exact rebuilt package consumer, host startup and downstream adoption remain open.

- Local workflow object bindings now follow declared task/rebuild dependencies;
  multi-provider credential scoping and actual object round-trip qualification
  remain separate work. Planner isolation and ambiguity regressions protect this path.


- Native query GET transport, authoring/graph/compiler binding and loopback regression
  are implemented. Complete maintained identity and exact-package
  starter qualification; preserve original query authority and snapshot semantics.

- Local workflow compiler and supervisor now carry exact caller workload/identity
  metadata, per-caller credentials and brokered endpoints. Complete actual
  create/observe/cancel/recovery qualification and shared-operator capability
  routing; metadata/source tests alone do not accept this runtime slice.

- Added tested local lease transport and exact caller credential authentication
  on the maintained server boundary. Complete compiler metadata and supervisor
  credential/endpoint wiring before accepting local workflow admission.

- Local resource storage now enforces replacement versions and optional deletion
  UID/version preconditions, with concurrency, restart and failed-write regressions.
  Target-owned local workflow admission remains open until compiled journeys pass.

Status: alpha.1 foundation started on `codex/v0.9-semantic-completion`.

- Corrected local application-host startup ordering for direct and transitive
  actor callers, with a generic compiler regression preserving routing bindings
  and independent receiver prerequisites. Full release qualification remains open.
- Local Hatchet credential bootstrap now depends on provider HTTP readiness,
  preserving migration/configuration ordering rather than relying on a TCP port.
- Aligned managed local PostgreSQL connection templates with the provisioned
  database, including model and authority/signal bindings; external connection
  projection remains separate and covered by its existing regression.

- Unified command-publisher EventLog selection across generated runtimes and local/AWS provider lowering; added isolation, ownership and ambiguity regressions. Original runtime revalidation remains open.

- Reused installation-value resolution for local startup/rebuild and retained declared stream database dependencies; original runtime and remaining local workflow/scheduler qualification are open.

- Added resumable enum preparation phases to native PostgreSQL migration lowering, with real PostgreSQL failure/replay/source-conflict regression. Full product migration and runtime acceptance remain open.

- Added exact provider and executable SQL identities to migration artifacts; local lifecycle execution and worker startup gating remain in progress.

- Added managed local PostgreSQL migration initialization, immutable artifact verification and worker startup gating, with a real Docker/PostgreSQL regression. External-provider migration execution and full product acceptance remain open.

- `[post-v0.9-blocked: CELLD_WORKERD_FILESYSTEM_DIRECTION]` Resume the parked
  Celld/OpenCode distributed `AgentHarness` only after upstream Celld clarifies
  whether its Workerd runtime will provide the filesystem/process semantics
  OpenCode requires and whether the maintainers will accept a contribution.
  Track the upstream discussion at
  <https://github.com/denoland/celld/issues/180#issuecomment-5508529943>.
  The exact experiment is preserved on `codex/v0.9-celld-opencode-parked`.
  Do not ship a partial VFS, fork OpenCode, or make this a v0.9 release gate.

- Added the first provider-neutral effect contract and receipt state machine,
  including stable logical identity, explicit provider guarantees, append-only
  transition validation, unknown outcomes, proven absence, and authorized
  operator resolution.
- Added a machine-readable alpha.1 foundation manifest and executable gate.
  It distinguishes the completed v0.8 source candidate from an exact released
  v0.8 migration baseline and fails closed before any v0.9 work writes
  deployment state.
- Derived the public contract inventory from all 62 publishable package
  manifests, 193 export-map entrypoints, 6,902 TypeScript exports, and 242
  typed diagnostic positions. The generated catalog stays dirty-checkable
  while per-symbol maturity/evidence review remains visibly in progress.
- Added deterministic authored implementation identity and a pure recursive
  profile-resolution plan. It preserves explicit sharing, inline parent/slot
  identity, typed guarantees, private provider-internal authority, source
  provenance, configuration-source provenance, lifecycle/readiness/migration
  metadata, and canonical serialization while rejecting missing bindings,
  incompatible capabilities, wildcard authority, identity collisions, and
  dependency cycles.
- Added the minimal development-only `journey()` declaration and local runner
  in `@applik8s/testing`. It traverses public admission, creates run-bound
  identities, records semantic assertions, returns a versioned public result,
  enforces real deadlines, and performs lease-authorized reverse-dependency
  cleanup with explicit absence proof and redacted evidence.
- Extended the provider-neutral journey boundary with verified native option
  selection, exact pre-handler admission for typed application fixtures, and a
  declared browser action bridge to the public command handle for lost-ack
  durable-result reconciliation. Handlers can read the exact admitted fixture
  record by declared ID and owner; real browser adapters cross the DOM with a
  JSON-safe command identity and resolve the client-owned handle without replay.
  Fixture evidence is prevalidated, every click observes fresh identity on its
  exact target, structural handle forgeries are rejected, and stale disposal is
  entry-specific. Client handles are immutable after registration, keeping
  reconciliation behavior bound to the private command entry.
  Independent source review, maintained-line integration, exact packed downstream
  consumption, and the original product journey remain required before release
  acceptance.
- [v0.9] Added `JourneyIdentityPublicHttpTransport.v1` to the source-owned
  journey contract. It preflights an opaque fixture-bound authenticated public
  HTTP client and independent fixture revocation before `begin()`, preserving
  zero-step blocked results when a local, deployed, or browser adapter lacks
  the capability. It does not provide host tokens, raw fetch, private clients,
  test routes, or physical product qualification. Independent review,
  maintained-line integration, exact packing/consumer replay, and original
  application journey results remain open.
  Fixture admission is context-issued object identity, not caller-supplied
  same-run claims: forged, substituted, unknown, cross-run, and claim-mutated
  fixtures are rejected before `as`, public-client binding, or revocation.
  Reissued fixtures retain a distinct lifecycle after an earlier fixture is
  revoked.
- Added the read-only deployment-migration proposal contract. It validates an
  exact source/codec baseline, maps semantic and provider-native physical
  identities deterministically, explains lifecycle-authority transfer and
  destructive consequences, and fails closed before mutation on ambiguity,
  provider incompatibility, unsafe ownership, or retained-data drift.
- Integrated recursive implementation resolution into the canonical
  `ApplicationPlan` and compiler artifact path. The plan now validates,
  serializes, diffs, explains, and renders concrete implementation identities,
  bindings, and private/reused dependency edges.
- Added the Astro/Starlight v0.9 documentation skeleton, versioned preview
  route, local Pagefind index, first effect-safety guide, plan/journey/public-
  contract/migration pages, and a release-checked site build. The first
  independent clean-context review remains intentionally open.
- Next foundation work: discover implementation declarations from the new
  profile authoring surface and establish independent clean-context evidence. Active
  migration/provider writes remain blocked until the exact released v0.8
  baseline exists.

## v0.8 Explainable portable runtime program

Status: implementation started on `codex/v0.8-rfps`; no release is authorized.

- Added the v0.8 exact-commit release-evidence contract and workflow lane.
  Cluster-free qualification no longer smuggles the Kubernetes operator E2E
  into its local actor command; real AWS, active-Cilium Kubernetes, platform,
  multi-architecture image, and browser receipts remain explicit release
  boundaries.

Current foundation increment:

- Restored filtered search-source frontier semantics across deterministic and
  PostgreSQL runtimes. Source synchronization tolerates positions owned by
  unrelated models and advances only through an exhausted page's authoritative
  high watermark; direct application still rejects non-contiguous changes.
- Closed the generated workflow-gateway Kubernetes SDK boundary with a focused
  runtime-kubernetes export; clean Agentic Start consumers no longer depend on
  workspace hoisting of a transitive `@kubernetes/client-node` package.
- Aligned task service-identity validation with generated function-native model
  execution: write transactions consume the authenticated principal, while
  read-only model scopes, object stores, and callable providers keep their own
  admitted authority and cannot retain an unused task identity.
- Aligned core function-native graph validation with compiler inference for
  same-authority multi-model writes: one declared writable participant remains
  the primary, while every writable participant must share the same required
  PostgreSQL transaction authority. Missing, read-only, nonparticipant,
  ambiguous, and cross-authority bindings fail closed.
- Preserved explicit function-native task boundaries when compiler-captured
  dependencies include child workflows. Task capabilities and retry policy now
  win classification; the child remains an injected task effect, and the
  authored handler is not incorrectly subjected to deterministic-orchestration
  restrictions.
- Added an optional replay-safe admission at the native TanStack physical
  adapter boundary. It composes with the existing observation sink while
  allowing a durable application to return retained output or reject unsafe
  redispatch before the provider is invoked; application lifecycle policy and
  accounting remain outside Applik8s.
- Preserved installation-selected task object-store credentials through the
  graph boundary, allowing profile-specific least privilege while keeping
  Secret values outside application contracts.

- Live-qualified the Kubernetes CronJob scheduler on OrbStack. The exact
  function-native path now runs from an event callback through the admitted
  management bridge and generated schedule-control service into a real Job.
  That Job uses a dedicated ServiceAccount with only `jobs/get`, reads
  `batch.kubernetes.io/cronjob-scheduled-timestamp`, runs as the pinned Node
  image's non-root UID/GID, completes the generated occurrence endpoint, and
  persists the exact durable receipt before update, restart repair, disable,
  removal, and leak-free cleanup.

- Live-qualified the generated Hatchet scheduling provider on OrbStack. The
  schedule-only worker uses an ESM-safe SDK heartbeat, decodes the canonical
  Hatchet transport carrier, and admits fixed, dynamic, and exact one-time
  occurrences through PostgreSQL. The receipt proves dynamic create, firing,
  replacement update, disable, deletion, exact scheduled-time preservation,
  two independent provider-deletion/pod-replacement repairs, the existing
  durable-workflow recovery packet, and leak-free TypeKro/Alchemy teardown.
  Deployed event callbacks now use the same typed `.schedule()`/`.unschedule()`
  surface through an admitted generated management bridge. Real EventBridge
  retry/DLQ/lifecycle/cost evidence remains separate release work.

- Kept generated Celld workers browser-safe by replacing their umbrella
  telemetry import with the focused runtime boundary and checking emitted
  artifacts for Node/Kubernetes dependency leakage.
- Aligned CelldFleet ArkType and CRD admission with the OCI provider's two
  immutable deployment forms: published repository digests and local-engine
  digest IDs; mutable tags remain rejected.
- Made Chirp's generated gateway dependencies explicit at the application
  boundary instead of relying on workspace-hoisted client, identity, runtime,
  AWS, or Kubernetes schedule packages.
- Kept target-specific server runtimes external in Vite/Nitro output so a
  portable application declares all providers but bundles only its shared web
  surface rather than every provider SDK.
- Separated deployed scheduling from the web host. Hosted and workflow-only
  applications emit the same focused schedule-control workload, while Vite
  `serve` retains the deterministic local scheduler. A clean Chirp production
  build now excludes TypeKro and the Kubernetes client from the relational web
  artifact without weakening target schedule ownership.
- Preserved qualified scheduler selection across the full compiler path. Named
  concrete schedulers, including Hatchet, execute in schedule control and
  receive only their captured provider bindings; only qualified unresolved
  `target-selected` schedulers remain external. The clean package-consumer gate
  packs all 60 packages, imports 108 public entrypoints, and proves exact
  schedule-control credential isolation.
- Narrowed TypeKro's compiler dependency to the public
  `@applik8s/deployment-compiler/runtime-access-parity` subpath and reconciled
  the executable module-boundary policy with the focused integrity,
  schedule-authority, core-contract, and provider-composition seams actually
  owned by v0.8 packages.

- Added versioned canonical application, graph-node, operation, source,
  provider, execution-boundary, artifact, and target identities without using
  source positions or timestamps as semantic identity.
- Added structured workspace-relative source provenance, provider guarantee,
  deployment-target, runtime-access, native-plan adapter, and bounded
  guest/host identity-envelope contracts in `@applik8s/core`.
- Added fail-closed foundation validation for identity collisions, ambiguous or
  wildcard runtime access, missing execution attribution, absolute source-path
  leakage, invalid native-plan summaries, and stale guest/host access records.
- Added the first canonical `ApplicationPlan` compiler over the existing
  `ApplicationGraph` and `ApplicationDeploymentGraph`, preserving distinct
  semantic, provider-resolution, and physical layers with deterministic JSON,
  timestamp-independent content identity, concise text, stable diffs, and
  Alchemy/TypeKro native-plan records.
- Added executable partial `check:v08:graph-provenance` and
  `check:v08:application-plan` gates. The machine-readable acceptance entries
  remain `implemented: false` until guest/host propagation, recursive source
  attribution, complete access inference, schemas, renderers, and integration
  evidence satisfy their full RFP evidence sets.
- Closed the generated Hatchet root-admission operational boundary with a
  configurable replay window, bounded paginated cleanup, terminal-provider
  verification, UID-fenced deletion, exact runtime-access projection for
  external OTLP credentials, and an OrbStack collector receipt proving the
  workflow/task retry link graph through worker replacement and cancellation.
- Closed function-native operation telemetry at the common framework execution
  seams. Generated HTTP and workflow/task calls, transaction-local handles, and
  compiler-owned atomic handles preserve one exact operation identity through
  direct, extracted, and helper-mediated invocation without double-wrapping AI
  tools or adjacent model/provider boundaries.
- Closed relational and Kubernetes model telemetry. PostgreSQL replay remains
  inert while live/retried attempts cover authorization and every authoritative
  write; ambient transactions propagate internal retry identity, and generated
  Kubernetes creates use the server-owned mutation seam.
- Added the independently consumable `@applik8s/celld-operator` package and
  provider-specific `CelldFleet` contract. TypeKro/Alchemy own singleton
  bootstrap and application inputs; the operator exclusively owns fleet
  children, current-generation status, restore-gated rollout, continuous drift
  repair, and blocking retained-data finalization. The aggregate actor gate now
  passes deterministic, Docker, realtime, and two-fleet OrbStack lifecycle
  evidence. The operator vertical also proves a distinct immutable Worker
  upgrade and reverse rollback with runtime-manifest evidence and state
  continuity; historical deployment receipts are replayed before rollback
  workloads advance. A distinct operator image upgrade now survives deliberate
  loss of every operator pod while preserving fleet readiness and actor state.
  A pinned prior CelldFleet structural schema also migrates through the normal
  TypeKro/Alchemy path while two persisted fleets survive the interrupted
  operator upgrade. Release qualification now requires only the published,
  anonymously verified multi-architecture operator image. Official Celld
  v0.2.1 to v0.3.0 and reverse replacement transitions pass with StatefulSet
  UID replacement and state continuity.
- Completed the local runtime gate with reload-group execution, authored-source watching, generated-output
  exclusion, retained credential/provider continuity, bounded child-runtime
  recovery, and dependency-aware structural reconciliation with rollback. A
  fresh npm-packed generated application proves cold start, real Start health,
  rebuild, structural reconciliation, child and supervisor recovery, retained
  data, reset, and teardown without app-local compiler dependencies. AWS-local
  structural hot reconciliation remains separate and explicitly unsupported.
- Qualified the supported AWS-local subset against pinned MiniStack: native
  S3, SQS, and ECR pass lifecycle, drift, restart, output, and cleanup evidence.
  Kinesis remains an upstream native AWS resource and now fails during
  AWS-local planning while the emulator lacks `ListTagsForResource`; it will
  not be replaced by a production provider fork. Corrected SQS duration units
  and enabled emulator persistence so restart evidence tests the intended
  contract.
- Completed the v0.8 development-agent preview vertical. Agentic Start emits
  opaque semantic provenance at selected product roots; the independent daemon
  resolves it against the current canonical ApplicationPlan into revision-bound
  source, graph, operation, and physical-plan attachments. The gate covers
  generated-app selection, named referent recovery, redaction, reviewed apply,
  truthful validation, broken-app portal survival, repair, journal recovery,
  source-governed OpenCode context, and undo.
- Completed bounded Kubernetes schedule capacity enforcement. The provider
  declares a 100-instance default ceiling, rejects high-cardinality schedules,
  and enforces create/remove capacity atomically in deterministic and
  PostgreSQL desired-state authorities with OrbStack lifecycle evidence.

Next, in manifesto dependency order:

1. Thread canonical execution/provenance identities through compiler discovery,
   generated artifacts, WIT, and the Rust host.
2. Emit source-attributed runtime-access requirements from typed handle calls
   and framework-generated behavior, failing closed on unresolved helper paths.
3. Complete ApplicationPlan schemas, authority/data-flow/access views, native
   plan adapters, graph renderer, diff policy, CLI output, and sensitive-canary
   qualification.
4. Build the lightweight local supervisor on the frozen plan/access contracts
   before expanding AWS, scheduling, observability, lakehouse, actors, or the
   development-agent preview.

## Guiding Priorities

`applik8s` should become the easiest serious way to build Kubernetes operators and durable, event-driven applications on the Kubernetes control plane. To get there, the next phase should harden the core programming and runtime semantics before expanding surface area.

The order below is intentional. Later packaging, CLI, and extension work should not outrun reconciliation correctness, observability, and ABI discipline.

## v0.7 Function-native and Agentic Start release

Status: active release qualification

Completed:

- Ordinary module-scope callback file-following, with unresolved and mutable
  local captures rejected, and exact public-facade placement for explicitly
  exported two-argument `Model.view(options, handler)` operations returned by
  included modules.
- Function-native one-shot `Model.query(contract, implementation)` across
  relational, analytical, and Kubernetes models, with graph-visible
  distinction from persistent `Model.view(...)` declarations.
- Maintained revisioned Documents, product-originated durable review, and
  execution-effective Agent Profile and Knowledge configuration in Agentic Start.
- Typed Agent Profile tool catalogs whose persisted selections resolve to the
  original compiled operation handles and fail closed before inference.
- Application-owned trusted-context scoping for collaborative agent
  conversations, runs, and usage, with personal causal-principal fallback.

Remaining release work is authoritative in `goal.md`, the v0.7 charter, and
the machine-readable v0.7 scorecard.

## v0.4 Durable Application Behavior Release

Status: release candidate

Completed:

- Versioned command/event contracts, canonical envelopes, and application-graph command/handler/processor nodes.
- PostgreSQL keyed serialization, optimistic concurrency, durable results, history, transitions, event/command outboxes, retention cleanup, and crash-safe relay.
- Generated JetStream processors with retry, dead-letter, lag observations, graceful drain, heartbeat probes, bounded resources, restricted networking, and non-root/read-only execution.
- Released TypeKro 0.26 NATS/NACK/JetStream integration with direct and KRO lifecycle evidence.
- Tree-shaken `@kubernetes/client-node` Core, Apps, and Custom Objects calls through the credential-safe WASM host boundary.
- Tenant Platform command, duplicate, concurrency, history/outbox, graceful restart, abrupt crash/redelivery, backlog, Kubernetes SDK, and clean deletion release evidence.
- Node-loadable packed JavaScript/declaration packages and normalized static handler schemas.

Deferred beyond v0.4:

- Provider-neutral tasks/workflows and Hatchet integration belong to v0.5.
- Public streams, subscriptions, projections, authenticated reactive delivery, ClickHouse, and React adapters belong to v0.6.
- KEDA and public processor placement/grouping overrides follow the fixed-concurrency release boundary.
- Refactor durable contract, graph, lowering, runtime, and provider modules before broadening v0.5 orchestration surface.

## Scoring

Each roadmap item has two scores from 1 to 10:

- Difficulty: implementation and verification complexity, including design ambiguity, cross-package scope, live-cluster behavior, and compatibility risk.
- Impact: expected improvement to correctness, excellence, and the public developer experience, independent of feature-count completeness.

## Milestone Tags

Roadmap work should use these tags so each milestone scope stays ambitious but honest:

- `[v0.1-required]`: must be true before a public v0.1 announcement.
- `[v0.1-wow]`: not strictly required for safety, but central to making v0.1 feel exceptional.
- `[v0.1-safety]`: release-blocking correctness, security, compatibility, or operational safety work.
- `[v0.2-typekro]`: required for applik8s v0.2 full TypeKro integration and the single-package integrated UX.
- `[v0.2-api]`: required for applik8s v0.2 typed Kubernetes API, application DSL, CRUD ergonomics, and permission bundle UX.
- `[v0.3-framework]`: required for applik8s v0.3 as a serious infrastructure-from-code framework and substrate-freeze release, including typed models, explicit storage semantics, migrations, generated jobs, stable app graph/runtime contracts, and production-grade app behavior.
- `[movement-v0.1]`: required for the first serious workload-movement operator built after applik8s v0.3 foundation work.
- `[post-v0.1]`: important, but should not block the first public release.
- `[later]`: strategic future work that should stay visible without expanding v0.1.

## v0.1 Go-Live Release Bar

Purpose: ship a first public release that proves the full developer experience end to end without claiming broad production maturity.

v0.1 should let a TypeScript developer:

- Done: author a typed CRD and proxy-first operator using the public package entrypoint.
- Done: run local operator tests that assert CRD schema, RBAC, operation plans, status, events, requeue, and finalizers.
- Done: build a WASM-backed operator bundle with predictable `dist/applik8s` output.
- Done: generate CRDs, RBAC, ServiceAccount, Deployment, runtime manifest, handler artifact, source maps, Dockerfile, and apply script.
- Done: deploy the generated operator to a pinned local Kubernetes context and watch it reconcile a sample CR.
- Done: see runtime-authored `Ready` conditions, handler-authored domain status, structured logs, and actionable diagnostics when things fail.
- Done: use TypeKro to install the operator and instantiate one of its CRDs through the ergonomic `typeKro.composition(...)` path.
- Done: run a polished ImageJob first-run path that demonstrates authoring, local test, build, live deploy, status, replay/debugging posture, and cleanup evidence.
- Done: document the TypeKro tutorial where an applik8s operator installs like a component, its CRD instantiates like a resource, and status composes through TypeKro-visible fields. Deeper live status-driven downstream composition is post-v0.1 polish.
- Done: fail closed for unsupported capabilities, unsafe schemas, unsupported runtime concurrency, incompatible ABI/manifest/runtime versions, and unsupported packaging/release claims.
- Done: publish clear maturity boundaries: v0.1 is for serious evaluation and early operator authoring, not yet a promise of multi-version CRD migration, arbitrary external capabilities, HA production rollout, or stateful cross-cluster failover.
- Done: enable ordinary async TypeScript handler code to execute in the WASM runtime, including direct `fetch` calls and SDK-backed tree-shaken bundled dependencies, while preserving operation-plan validation and runtime timeout enforcement.
- Done: define the v0.1 security boundary for direct handler `fetch`: no ambient filesystem/environment access, network enabled only through WASI HTTP, and release docs distinguish direct fetch from audited declared capabilities.

Release decision: v0.1.0 does not need an RC ceremony. Remaining roadmap items improve depth, portability, and polish after launch; they do not block the first pre-1.0 public evaluation release as long as public docs keep the supported path and unsupported boundaries explicit.

v0.1 should not require:

- `[post-v0.1]` Helm, Kustomize, OLM, or OCI bundle distribution.
- `[post-v0.1]` Multi-version CRDs, conversion webhooks, or storage migration.
- `[post-v0.1]` General cloud/database/queue/object-store/identity capabilities.
- `[v0.1-safety]` Any multi-cluster application movement or disaster-recovery work, demos, APIs, docs, package metadata, or v0.1 release commitments.
- `[post-v0.1]` Formal SLSA-level provenance enforcement, as long as unsigned/no-SBOM/no-provenance posture is explicit.

## v0.2 TypeKro And Typed Kubernetes API Release Bar

Purpose: make applik8s feel like one coherent TypeKro-native product and a typed Kubernetes application DSL while preserving the clean adapter boundary, explicit operation plans, fail-closed permissions, and shared runtime guarantees.

Positioning: v0.2 is allowed to be the memorable Kubernetes-native proof. GuestBook can remain CRD-backed because it demonstrates the machinery clearly, but the release must not imply that CRDs are a general-purpose application database. Public examples and docs should state the boundary: CRDs are appropriate for Kubernetes/control-plane resources and low/moderate Kubernetes-native domain state; high-volume product data belongs in explicit storage-backed models planned for v0.3.

applik8s v0.2 should let a TypeKro and operator author:

- Done: install one package, `@applik8s/applik8s`, and get the integrated SDK, compiler-facing authoring APIs, TypeKro adapter, and TypeKro factory re-exports.
- Done: import TypeKro factories from `@applik8s/applik8s/factories`, including `simple`, `kubernetes`, `helm`, and supported ecosystem factory namespaces that are safe to re-export.
- Done: import the grouping-aware TypeKro surface from `@applik8s/applik8s` or `@applik8s/applik8s/typekro`, including wrapped `kubernetesComposition`, `resource`, `resources`, `composition`, `operationTarget`, `targetFactory`, and `graphAdapter`.
- Done: support both explicit and implied application authoring for the v0.2 slice: the golden path infers generated servers, listener grouping, indexes, aggregations, RBAC, and TypeKro install relationships from the enclosing composition when unambiguous; explicit forms remain available for advanced control, libraries, custom boundaries, and ambiguity resolution.
- Done: read registered owned CRDs from handlers through typed live clients, e.g. `resource.read.resource(GuestBookEntry).get(...)` and `.list({ namespace, labels })`, returning typed objects instead of untyped Kubernetes JSON.
- Done: keep reads and writes semantically distinct: typed reads perform live Kubernetes reads through declared host support, while `apply`, `patch`, `delete`, status assignment, finalizers, events, and TypeKro operation targets append explicit operation-plan entries.
- Done: provide typed CRUD helpers around registered CRDs without hiding effects: handler writes remain explicit operation-plan entries, while generated app-server actions are resource-centric runtime calls with inferred RBAC and fail-closed dynamic access checks.
- Done: expose permission bundles as public API so common authoring code does not require hand-writing raw RBAC: `Resource.permissions.read()`, `watch()`, `apply()`, `patch()`, `patchStatus()`, `delete()`, `finalize()`, `manage()`, plus built-in bundles such as `sdk.permissions.k8s.ConfigMap.apply()` and `sdk.permissions.events.write()`.
- Done: infer safe permission bundles where usage is statically or declaratively known, and require explicit bundles where dynamic usage would otherwise be ambiguous; unsupported inferred permissions fail closed at compile/manifest generation time.
- Done: validate live read permissions before handler execution and validate planned write permissions before Kubernetes effects, with diagnostics that name the missing resource/verb path.
- Done: add runtime host support for typed CRD `get`/`list` reads with namespace, exact name, label selector, field selector, pagination token, and bounded result-size behavior.
- Done: keep the typed client generated from the operator's registered resources and declared external resources; no ambient cluster-wide dynamic Kubernetes client in the golden path.
- Done: make applik8s `operator(...)` results directly callable inside applik8s-wrapped `kubernetesComposition(...)`, so `const installed = imagePipeline({ namespace, replicas })` installs the operator and returns TypeKro-visible CRD factories/status.
- Done: preserve the rule of thumb: outside applik8s `kubernetesComposition(...)`, a callable operator is an operator object; inside it, calling the operator means install this operator as part of the TypeKro composition.
- Done: resolve callable operator install bindings at compile time into ordinary applik8s artifacts: CRDs, RBAC, ServiceAccount, Deployment, bundle/runtime metadata, generated CRD factories, and status projections.
- Done: keep plain YAML as the inspectable substrate while TypeKro becomes the preferred integrated application deployment experience.
- Done: use TypeKro resource instances as listener sources through `const deployment = Deployment(args); deployment.on.updated(handler)` without defining duplicate applik8s CRDs.
- Done: default TypeKro-backed listener grouping to the enclosing applik8s-wrapped `typeKro.kubernetesComposition(...)` and synthesize one operator manifest/RBAC/runtime bundle for that composition.
- Done: override listener grouping explicitly through `resource.on.updated(operator, handler)` for cross-composition or library-authored listener registration.
- Done: support scoped listener groups: `Resource.instances([...]).on.event(handler)`, `Resource.where(selector).on.event(handler)`, and `typeKro.resources([...]).on.event(handler)`.
- Done: lower listener scopes to explicit manifest watch scopes: exact namespace/name, finite address sets, label selectors, and field selectors where Kubernetes can enforce them.
- Done: reject selector/predicate forms that cannot be lowered to Kubernetes watch semantics or generated labels; no hidden global listener registration and no JavaScript-object-identity watch semantics.
- Done: infer watch/list/read/status/finalizer/event RBAC from TypeKro-backed listener sources and prove permissions through shared compiler/runtime gates.
- Done: prove permission bundle output through generated manifests and host preflight tests for read/list/watch/apply/patch/delete/status/finalizer/event cases.
- Done: make external TypeKro-backed resources visible in manifests and RBAC as watched resources while never emitting them as owned CRDs.
- Done: route runtime handler invocations according to the manifest watch scope, not only GVK/event.
- Done: preserve TypeKro operation-target apply/delete semantics in handlers, including reverse dependency ordering and RBAC inference.
- Done: provide character, vertical, generated-manifest, and live e2e tests for listener authoring, grouping, duplicate-scope diagnostics, scoped watch routing, RBAC inference, TypeKro operation targets, and TypeKro install composition.
- Done: replace the static SSR demo with a GuestBook flagship that uses `GuestBook`, `GuestBookEntry`, and `GuestBookPageViewBucket` CRDs; typed live reads; generated server/indexer/aggregate workloads; status updates; events; typed permission bundles; and buffered counters.
- Done: publish docs showing the typed CRUD mental model: live reads are explicit and permissioned, writes are planned and validated, generated RBAC is inspectable, and unsupported dynamic usage fails closed.
- Done: publish docs showing the single-package UX: infrastructure composition and event handlers in one TypeScript file using TypeKro factories plus applik8s listener semantics.
- Done: live TypeKro-native tutorial proves generated operator install through TypeKro artifacts, CRD factory-created `ImageJob` instances, status-composed downstream `ConfigMap`, and scoped external `Deployment` listener routing.
- Done: keep TypeKro itself independent from applik8s; the dependency direction remains adapter depends on TypeKro, not TypeKro depends on applik8s.
- Done: add composition-scoped application servers through `app.server(...)`, generating HTTP runtime bundles, Deployments, Services, ServiceAccounts, RBAC, generated source maps, and route diagnostics from the enclosing `kubernetesComposition(...)`. Optional ingress/gateway exposure remains post-v0.2.
- Done: add resource-centric runtime actions for app/server scopes: `Resource.create(...)`, `Resource.get(...)`, `Resource.query(...)`, `Resource.patch(...)`, `Resource.delete(...)`, and `Resource.increment(...)`, while preserving explicit permission validation and fail-closed dynamic access checks.
- Done: add cache-backed `Resource.index(...)` declarations for selector-compatible, sorted, and paginated read models so public request paths do not rely on unindexed list-all Kubernetes API calls.
- Done: add `app.aggregate(...)` for batched/debounced derived status updates over resource event streams. Hot-target/conflicting-aggregation diagnostics are post-v0.2 hardening.
- Done: add first-class bucketed counter primitives for traffic-style metrics, including page-view buckets, so high-frequency user actions do not become per-request Kubernetes writes.
- Done: make resource event examples demonstrate visible domain behavior such as moderation, status transitions, and counters, not only bookkeeping.
- Done: provide a whole-app TypeKro install surface for composed apps that includes CRDs, desired instances, generated servers, indexers, aggregations, handlers, RBAC, and status projection as one typed unit.
- Done: document GuestBook as a Kubernetes-native proof rather than a database pattern, including explicit guidance on when to use CRDs, when to use cache-backed indexes, and when future `model(...)`/database-backed state is the right abstraction. `entity(...)` and `app.crd(entity, ...)` are present; `app.model(entity)` fails closed until v0.3 storage semantics are real.

v0.2 should not require:

- `[later]` TypeKro core changes or global monkey-patching of TypeKro factories.
- `[later]` Arbitrary JavaScript predicate lowering beyond selectors or generated-label semantics.
- `[later]` Ambient untyped Kubernetes clients, broad dynamic API discovery from handlers, or direct in-handler Kubernetes writes outside operation plans.
- `[later]` Production multi-cluster movement guarantees outside the supported workload-movement scope.

## v0.3 Infrastructure-From-Code Framework And Substrate-Freeze Release Bar

Purpose: turn the v0.2 TypeKro-native application proof into a serious infrastructure-from-code framework with honest state semantics, typed app-data models, real storage backends, production-grade generated server/runtime behavior, and migration/diagnostic discipline. v0.3 should also freeze the applik8s substrate contracts that a future workload-movement operator can depend on without large API rewrites after v0.3.

applik8s v0.3 should let an infrastructure/application author:

- Decision: v0.3-required app/provider APIs are stable public APIs for the pre-v1 line, not experimental user-facing seams. Missing implementation may still fail closed, but the public contract should be shaped and tested before broad implementation.
- Decision: model operations inside callbacks that applik8s serializes into generated runtimes must execute through generated runtime clients. The same model operations in ordinary callbacks or async functions are script execution and must execute through an explicit script-execution runtime path rather than being silently treated as generated-runtime calls.
- `[v0.3-framework]` Define reusable typed shapes with schema-first `entity(...)`, then materialize them inside `app(...)` through `app.crd(entity)` or `app.model(entity)`, where both return objects that implement the same core resource-like ergonomics for `create`, `get`, `query`, `patch`, `delete`, `index`, and `on.created/on.updated/on.deleted` where those semantics are supported.
- `[v0.3-framework]` Keep backend semantics explicit at app materialization time: `app.crd(entity)` means Kubernetes control-plane resource; `app.model(entity)` means application data backed by an explicit `TransactionalDatabase` provider.
- `[v0.3-framework]` Treat `app(...)` as the distributed application context and dependency injection boundary, with `app.defaults(...)` and `app.provide(...)` binding typed capability interfaces such as `TransactionalDatabase`, `IndexStore`, `CounterStore`, `EventSource`, `Secret`, `Queue`, `ObjectStorage`, and `HttpExposure` to concrete providers.
- `[v0.3-framework]` Provide at least one production-plausible storage-backed model implementation, likely Postgres first, provisioned through TypeKro/Kubernetes resources and surfaced through generated app runtime clients.
- `[v0.3-framework]` Add model schema migration primitives with generated, inspectable migration jobs and compatibility checks.
- `[v0.3-framework]` Support typed database constraints and indexes for model-backed entities without pretending they are portable to CRD-backed resources.
- `[v0.3-framework]` Replace prototype generated app server source-string execution with real bundle extraction, runtime dispatch, closure/module semantics, source maps, and route/action-level diagnostics.
- `[v0.3-framework]` Add first-class typed `config(...)` and `secret(...)` primitives for environment variables, mounted files, Kubernetes Secret/ConfigMap references, generated RBAC, and redaction-aware diagnostics.
- `[v0.3-framework]` Add explicit `expose(...)` or equivalent ingress/gateway primitives for Service, Gateway/Ingress, TLS/cert-manager, hostnames, and status URL projection.
- `[v0.3-framework]` Add `job(...)` and `schedule(...)` primitives for durable background work, retries, cleanup, maintenance, and migration-style tasks.
- `[v0.3-framework]` Define and test a stable app graph IR for servers, operators, CRDs, models, indexes, aggregates, counters, jobs, providers, permissions, generated workloads, and TypeKro resources before lowering to Kubernetes/TypeKro artifacts.
- `[v0.3-framework]` Stabilize provider interfaces for `TransactionalDatabase`, `IndexStore`, `CounterStore`, `EventSource`, `Secret`, `Queue`, `ObjectStorage`, `HttpExposure`, and credential material so applications depend on contracts rather than concrete infrastructure helpers.
- `[v0.3-framework]` Add durable phase/status semantics for generated jobs and app-level processes: phase, step status, observed generation, retry policy, idempotency key, last successful step, terminal failure, blocked/progressing/ready/finalized conditions, and partial-failure diagnostics.
- `[v0.3-framework]` Stabilize operation-target contracts for `ctx.apply(ref)`, `ctx.delete(ref)`, TypeKro operation targets, dry-run/plan output, owner references, finalizers, and RBAC inference.
- `[v0.3-framework]` Stabilize watch/scope contracts for exact objects, finite object sets, label selectors, field selectors, mixed TypeKro resource groups, and external watched resources.
- `[v0.3-framework]` Define CRD/schema compatibility rules for v0.3-era domain CRDs, including what is stable before conversion webhooks or stored-version migration land.
- `[v0.3-framework]` Split generated app/runtime implementation into maintainable modules for server runtime, model runtime, indexer, aggregate worker, counter flushing, job runner, Kubernetes client, diagnostics, and provider adapters.
- `[v0.3-framework]` Publish a v0.3 release compatibility policy that marks stable public APIs, documented internal contracts, experimental seams, and post-v0.3 surfaces.
- `[v0.3-framework]` Add basic observability declarations for generated servers, indexers, jobs, and operators: health/readiness, structured logs, metrics hooks, events, replay artifacts where applicable, and source-mapped failure reports.
- `[v0.3-framework]` Make unsupported cross-backend assumptions fail closed. Shared ergonomics must not hide differences between Kubernetes watches, SQL transactions, cache consistency, and generated model events.
- `[v0.3-framework]` Provide a serious substrate pressure test, likely a tenant/platform control-plane application rather than workload movement itself, showing CRDs for control-plane state, models for app data where needed, real storage, generated servers, jobs, and TypeKro infrastructure as one typed unit.

Current prep status:

- Done: add core contract fixtures for migration plans, compatibility checks, migration history metadata, runtime module boundaries, diagnostic taxonomy, and v0.3 provider requirement breadth.
- Done: promote the first Postgres `TransactionalDatabase` vertical from placeholder to real generated infrastructure: CNPG Cluster, generated migration Job, SQL ConfigMap, diagnostics ConfigMap, generated server runtime client, and live E2E coverage.
- Done: support typed `app.defaults({ models })`, `app.provide(TransactionalDatabase, ...)`, and explicit model store bindings as stable app-scoped provider paths for the Postgres TransactionalDatabase slice.
- Done: freeze public `GeneratedJobContract`, generated phase/status, and TransactionalDatabase guarantee contracts with type, graph, integration, and character coverage.
- Done: add runtime-module artifact boundary coverage for server, model runtime, job runner, diagnostics, and provider adapter modules, including Kubernetes-safe ConfigMap key mapping.
- Done: add migration compatibility/history/failure-mode diagnostics contracts for missing credentials, bad SQL/job failure, schema drift, incompatible table/index shape, and destructive-change rejection.
- Done: enable the first public `app.job(...)` and `app.schedule(...)` slice as generated Kubernetes Job/CronJob resources with graph nodes, diagnostics ConfigMaps, durable status metadata, terminal-failure diagnostic templates, and public binding types.
- Done: route generated job and model-migration diagnostics through shared generated-job status/idempotency helpers so diagnostics encode phase, observed generation, retry count, status target, idempotency key, and partial effects.
- Done: add v0.3 runtime module ABI metadata and generated durable status-updater interfaces, plus emitted status-runtime ConfigMaps for public jobs and model migration jobs.
- Done: add the executing generated-job status reconciler slice: consolidated app-level status-runtime Deployments, ServiceAccounts, RBAC, Kubernetes Job/CronJob observation, durable status calculation/history, and a runtime-owned status ConfigMap observed by KRO for authoritative application-status projection.
- Done: prepare v0.3 freeze-interface tests for operation-target lowering, watch-scope lowering, migration drift checks, and the integrated pressure-test gate before broad implementation continues.
- Done: add v0.3 cleanup contract tests for concrete pressure-test graph/artifact anchoring, operation-target artifact-only lowering, compatibility-policy labels, CRD schema compatibility fixtures, Kubernetes-client runtime module separation, and fail-closed broad-watch rejection.
- Done: add `test:transactional-database:script-runtime:live` as the opt-in live Postgres script-runtime TransactionalDatabase validation command. Set `APPLIK8S_TRANSACTIONAL_DATABASE_SCRIPT_RUNTIME_DATABASE_URL` to run the live CRUD/diagnostic assertions.
- Done: live TypeKro/CNPG/Postgres TransactionalDatabase E2E validates the consolidated status reconciler's durable ConfigMap and KRO-owned hydration of the structural `status.applik8s.jobs` application status path.
- Done: add and live-confirm the Tenant Platform control-plane pressure test through TypeKro apply, CNPG provisioning, generated migration preflight/retry, authoritative generated-job app status, generated admin server, and Postgres-backed `TransactionalDatabase` Account create/query behavior in the pinned `orbstack` context.
- Done: close the generated status reconciler namespace bug exposed by the live Tenant Platform gate by emitting a concrete `APPLIK8S_NAMESPACE` for namespaced status reconcilers and adding generated-artifact coverage for that environment contract.
- Done: remove the Tenant Platform live-test query-string workaround by lowering Hono path parameters into generated route `request.query` alongside URL search params.
- Done: strengthen generated/script Postgres `TransactionalDatabase` parity guards and align generated runtime table-cache/status-patch behavior with the script-execution runtime.
- Done: implement public operation-target dry-run planning through `plan(target, { dryRun: true })`, backed by `operationTargetArtifacts.dryRunPlan`, fail-closed missing-artifact diagnostics, public type coverage, dispatcher/proxy tests, and live TypeKro operation-target E2E coverage.
- Done: harden durable generated-job status ConfigMap ownership by making it runtime-created and runtime-owned, leaving `status.json`, `applik8s-jobs.json`, and `updatedAt` outside KRO desired-state reconciliation while KRO observes it through `externalRef`; Tenant Platform live gate passes with the application CR as the authoritative read surface.
- Done: add generated-artifact coverage for unsupported watch predicates so unlowerable label selector expressions emit fail-closed app graph diagnostics instead of silently broadening runtime watches.
- Done: replace generated server startup-time dependency installation with a deterministic esbuild-produced server bundle, source map, route manifest, and runtime bundle manifest; generated artifact coverage asserts no `package.json`, no startup `npm install`, and Kubernetes ConfigMap size safety.
- Done: add generated-job status history retention in the runtime-owned status ConfigMap via `history.json`, preserving the latest job map and compact per-job history with a 20-entry cap; Tenant Platform live coverage checks a retained migration completion entry.
- Superseded: the earlier non-authoritative app-status fallback was replaced by a KRO-owned `externalRef`/CEL projection. The runtime-created ConfigMap remains the durable store, while KRO authoritatively owns `status.applik8s.jobs`.
- Done: add one bounded Kubernetes-native default for every v0.3 provider interface; additional cloud-scale adapters remain optional overrides.
- Done: strengthen generated-server route/action diagnostics so route action failures emit the declared `applik8s-route-action-failure` event with route metadata, failure policy, partial-effects marker, diagnostic payload, and stack fields.
- Done: durable generated-job status is locally covered for multi-job, CronJob, restart recovery, bounded history, idempotency, and conflict diagnostics. The current candidate adds authoritative KRO-owned root status hydration; live confirmation is required before release.
- Done: operation-target, watch-scope, migration-drift, and pressure-test contracts are shaped, tested, and covered by the v0.3 local/generated/live prerelease gates, including artifact-backed dry-run planning and fail-closed unsupported watch-predicate diagnostics.
- Done: generated server packaging no longer installs dependencies at pod startup for generated-source servers; deterministic bundles, source maps, route manifests, runtime bundle manifests, health checks, route/action diagnostics, and metadata-only supply-chain posture are part of the v0.3 release evidence.
- Remaining: script-execution `TransactionalDatabase` runtime live parity should be captured when the release context provides `APPLIK8S_TRANSACTIONAL_DATABASE_SCRIPT_RUNTIME_DATABASE_URL`; absent that URL, generated-runtime live Postgres evidence and script-runtime local/contract parity remain the v0.3 gate.
- Remaining: generated runtime implementation should continue deeper modularization after v0.3, especially around provider adapters and future indexer/aggregate/counter runtime split-out, but current runtime module boundaries are covered by v0.3 contracts.

v0.3 should not require:

- `[later]` Transparent portability of arbitrary model code across CRD, SQL, document, queue, and cache backends.
- `[later]` Hiding Kubernetes, TypeKro, database, or cache operational semantics behind one universal object model.
- `[later]` Building a general web framework unrelated to Kubernetes/infrastructure composition.
- `[movement-v0.1]` Building the workload-movement operator itself, or implementing full stateless/stateful movement, beyond freezing the applik8s contracts it will depend on.
- `[later]` Generic workflow orchestration beyond Kubernetes-native generated jobs and durable phase/status primitives.
- `[later]` Broad external provider ecosystem coverage beyond the concrete providers needed to prove stable v0.3 seams.
- `[later]` Helm, Kustomize, OLM, OCI, SLSA, SBOM, or admission-policy enforcement, unless needed only as documented compatibility posture.

## Post-v0.3 Workload Movement Release Bar

Purpose: build the first serious workload-movement operator after the applik8s v0.3 framework foundation and prove that the applik8s TypeKro integration is strong enough for real workload movement, not only tutorial operators.

The workload-movement proof depends on the applik8s v0.3 foundation. It should act as the pressure-test application for TypeKro listeners, watch scopes, RBAC, runtime, storage semantics, jobs, diagnostics, and packaging surfaces.

The workload-movement release should let an operator user:

- `[movement-v0.1]` Install the workload-movement operator built with applik8s TypeKro factory/reconciliation APIs.
- `[movement-v0.1]` Model source and target environments, movement plans, workload selections, dependency ordering, policy gates, and movement status as Kubernetes resources with clear schemas and status conditions.
- `[movement-v0.1]` Move stateless workloads according to the supported spec, including Deployments, ReplicaSets where relevant, Services, ConfigMaps, Secrets by reference policy, ServiceAccounts, RBAC objects, Ingress/Gateway-facing resources where supported, PodDisruptionBudgets, and related selectors/labels/annotations.
- `[movement-v0.1]` Move stateful workloads according to the supported spec, including StatefulSets, PVC/PV relationships, StorageClasses where policy allows, volume snapshot/restore or equivalent data-transfer hooks, stable identity, ordering, readiness, and rollback/abort behavior.
- `[movement-v0.1]` Preserve workload dependency ordering so infrastructure, identity, configuration, networking, storage, and workloads are planned and applied in a safe sequence.
- `[movement-v0.1]` Expose dry-run/plan output before effects, with explicit apply/delete/status/finalizer operation plans visible through applik8s diagnostics.
- `[movement-v0.1]` Provide finalizer-driven cleanup and abort semantics so partially moved workloads have durable status and safe teardown behavior.
- `[movement-v0.1]` Track per-workload and whole-plan status with `Ready`, phase, observed generation, progress, errors, last successful step, and actionable recovery guidance.
- `[movement-v0.1]` Handle stateless cutover, stateful preflight, stateful data movement, readiness verification, and post-cutover validation as explicit phases rather than hidden side effects.
- `[movement-v0.1]` Use applik8s TypeKro listeners to watch selected workload resources and dependent resources through exact, finite, and selector scopes.
- `[movement-v0.1]` Use applik8s operation targets to render and apply TypeKro/Kubernetes desired target resources while preserving validation and RBAC preflight.
- `[movement-v0.1]` Generate least-privilege RBAC for all watched, read, apply, patch, delete, status, finalizer, event, and storage/snapshot resources used by the movement plan.
- `[movement-v0.1]` Include local, character, vertical, generated-manifest, and live e2e tests that prove stateless movement, stateful movement, failure diagnostics, abort/finalize behavior, and idempotent reruns.
- `[movement-v0.1]` Document the supported workload kinds, unsupported kinds, storage assumptions, cluster/version assumptions, credential boundaries, and safety limits without implying generic disaster recovery beyond the implemented spec.

The workload-movement release should not require:

- `[later]` Full arbitrary workload portability for every Kubernetes API or third-party CRD.
- `[later]` Transparent data-plane replication without explicit storage/snapshot/data-transfer semantics.
- `[later]` Production disaster-recovery claims beyond the supported movement spec and tested environments.

## 1. Reconciliation Correctness Contract

Status: in progress
Difficulty: 9/10
Impact: 10/10

Purpose: define and implement exact semantics for every operation a handler can return.

Work:
- Specify operation semantics for `apply`, `status`, `patch`, `delete`, `event`, `finalizer`, and `requeue`.
- Done: specify and implement operation-target apply/delete semantics through canonical dispatcher graph/target rendering, including TypeKro reverse dependency ordering for deletes.
- `[v0.1-safety]` Define handler idempotency expectations.
- Done: define and implement initial conflict retry/backoff behavior with manifest-driven bounded exponential backoff.
- Done: define retry attempt accounting as in-memory scheduling/diagnostic state only; durable correctness must still come from idempotent reconciliation and Kubernetes state.
- Done: define how retry exhaustion is reflected in status diagnostics without relying on in-memory state for correctness.
- Done: define partial failure behavior when one operation in a validated plan fails after prior operations succeeded.
- Done: add an explicit partial-failure recovery model that distinguishes validation-time no-effect failures from apply-time failures after earlier effects are visible.
- Done: define and implement server-side apply field-manager ownership: explicit apply managers are validated before effects, handler apply/status ownership is distinct from runtime-authored lifecycle status ownership, and invalid managers fail closed.
- Done: define and implement status subresource behavior and fallback policy: generated manifests declare `statusSubresource`, and the host rejects owned-CRD status writes without it before effects instead of falling back to spec patches.
- Done: validate operation-plan RBAC declarations before Kubernetes effects so undeclared apply/patch/delete/status/finalizer/event permissions fail closed.
- Done: validate JSON Patch operation structure before Kubernetes effects, including pointer-shaped `path`/`from` and operation-specific `value` requirements.
- Done: validate event regarding namespace semantics before effects, so Events require an explicit namespaced regarding object or a namespaced owner default.
- Done: validate delete options before Kubernetes effects, including rejecting negative or fractional `gracePeriodSeconds`.
- Done: define and implement initial safe ownerReference behavior for same-namespace applied child resources, preserving explicit ownerReferences.
- Done: define initial ownership policy for cluster-scoped resources, cross-namespace resources, explicit opt-out, and resources with handler-provided ownerReferences.
- Done: define and implement fail-closed namespace/scope policy for known built-in operation targets: namespaced resources must declare a namespace, cluster-scoped resources must not, and unknown CRD scope remains host/manifest-aware.
- Done: reject handler-authored apply resources that attempt to set server-populated Kubernetes metadata such as `uid`, `resourceVersion`, `generation`, timestamps, or `managedFields` before effects.
- Done: add operation-plan ownership policy metadata for applied resources so garbage-collection behavior is explicit and testable.
- Done: define and implement split finalizer phase ordering: add before child side effects; remove after cleanup/effects.
- Done: host preflight rejects finalizer mutations outside a handler's declared finalizer ownership metadata before effects, while preserving legacy behavior for handlers without finalizer declarations.
- Done: define handler event routing semantics for `created`, `updated`, `deleted`, and `finalize` as reconciliation predicates, not exactly-once events.
- Done: implement `deleted` as best-effort deletion-timestamp routing after `finalize` priority and before reconcile fallback.
- Done: define and implement `statusChanged` as a best-effort predicate over current observed status, without relying on lossless watch history.
- `[v0.1-safety]` Define delete/finalize lifecycle behavior, including deletion-timestamp routing and finalizer requirements.
- Done: define and implement exact finalizer ownership/routing when finalize handler registrations declare owned finalizer names; legacy non-empty-finalizer routing remains only for undeclared handlers.
- Done: add host contract tests for declared finalizer mutation allow/deny behavior and legacy undeclared-handler compatibility.
- Done: runtime rejects non-canonical operation ordering before effects instead of relying only on SDK/compiler producers.
- `[v0.1-safety]` Add tests that make these guarantees executable.

Primary artifact: `RECONCILIATION_CONTRACT.md`.

## 2. Adversarial E2E Coverage

Status: in progress
Difficulty: 8/10
Impact: 9/10

Purpose: prove the reconciliation contract against real Kubernetes behavior, not only happy paths.

Work:
- Done: status field ownership conflict e2e proves failed status stops later effects and preserves the external status owner.
- Done: server-side apply field ownership conflict e2e proves failed apply stops later effects and preserves the external field owner.
- Done: delete and finalize e2e proves deletion-timestamp reconciliation, child cleanup delete, finalizer removal, and owner CR deletion.
- Done: finalizer add/remove lifecycle e2e proves add before normal processing and remove during finalize cleanup.
- TypeKro operation-target delete e2e with dependency-aware reverse teardown ordering.
- Done: controller restart and resync e2e proves startup reconciliation recreates missing child state after the operator is scaled down and back up.
- Done: RBAC denial diagnostics e2e proves forbidden API calls surface operation-level diagnostics and stop later effects.
- Done: malformed handler output e2e proves full-plan validation rejects invalid status payloads before any Kubernetes effects.
- Done: same-namespace ownerReference e2e proves applied child resources default to a controller ownerReference for the reconciled owner.
- Done: `finalize` event-routing e2e proves deletion-timestamp objects dispatch to a registered finalize handler instead of the reconcile handler.
- Done: finalize routing requires a deletion timestamp and a non-empty finalizer list, with reconcile fallback for deletion-timestamp objects that have no finalizers.
- Done: exact matching-finalizer routing when handler registrations declare owned finalizer names.
- Done: `created` event-routing e2e proves generation-1 objects dispatch to a registered created handler instead of the reconcile handler.
- Done: `updated` event-routing e2e proves a spec patch increments generation and dispatches to a registered updated handler instead of the reconcile handler.
- Done: host contract tests prove generation greater than 1 dispatches to a registered updated handler, with reconcile fallback when no specific event handler exists.
- Done: cluster-scoped CRD/operator live e2e proves generated ClusterRole/ClusterRoleBinding behavior and no invalid namespaced ownerReference defaulting from a cluster-scoped owner.
- Done: multi-namespace child live e2e proves cross-namespace child writes require explicit live RBAC and do not receive invalid cross-namespace ownerReferences.
- Done: focused partial operation failure live e2e proves diagnostics identify the failed operation, prior successful effects are visible, and later effects are skipped after a post-preflight Kubernetes RBAC denial.
- Done: focused adversarial live suite covers cluster-scoped ownership, multi-namespace child behavior, undeclared-permission preflight, host-routed HTTP capability execution with SecretRef auth/idempotency/redaction, and Lease failover. Difficulty: 9/10. Impact: 10/10.
- `[v0.1-safety]` Add a live e2e fixture matrix that distinguishes no-effect validation failures from after-effect Kubernetes failures and records expected status/log/replay evidence for each. Difficulty: 8/10. Impact: 9/10.
- `[v0.1-safety]` Keep adversarial e2e maintainable by splitting scenario helpers or focused files before the live test becomes hard to diagnose.
- `[v0.1-safety]` Split live reconcile e2e into focused scenario files before adding another major adversarial matrix.
- `[v0.1-safety]` Add live e2e coverage for handler timeout/cancellation once the runtime enforces timeout policy.
- Decompose the dense live reconcile e2e into focused files before adding another broad adversarial scenario group.
- Treat live e2e decomposition as an engineering-quality blocker before adding more scenarios beyond schema/finalizer/leader-election essentials.
- Done: live coverage for undeclared-permission preflight distinctly from raw Kubernetes RBAC denial proves both fail-closed layers.
- Done: adversarial e2e for cluster-scoped ownership and cross-namespace child resources before broadening owner policy.
- `[v0.1-safety]` Add live e2e coverage for shutdown readiness and controller stream cancellation once a reliable harness can signal the operator pod.
- Done: live e2e coverage for Lease failover proves HA readiness and controller stream ownership against real Kubernetes behavior.
- Done: live e2e coverage for host-routed HTTP capabilities proves idempotency-key propagation, generated Secret RBAC, Kubernetes Secret lookup, redacted auth behavior, and fail-closed missing-secret behavior.
- Clean up opt-in e2e gating so optional suites skip clearly when their required environment flags/context are absent, instead of failing for expected non-configured local runs.
- Done: centralized e2e opt-in gating for generated-artifacts and live-reconcile suites so non-opted-in local runs skip clearly under the e2e Vitest config.

## 3. Status And Lifecycle Conventions

Status: in progress
Difficulty: 7/10
Impact: 9/10

Purpose: give operator authors a predictable way to report durable progress and failure.

Work:
- Standardize `conditions`, `observedGeneration`, `phase`, `message`, and `lastTransitionTime` conventions.
- Done: define and implement success `Ready=True` and stale-generation `Ready=Unknown` conventions, not only failure conditions, for convention-enabled CRDs.
- `[v0.1-required]` Decide how handler diagnostics surface on CR status and Kubernetes Events.
- Done: surface handler invocation and plan-application failures as best-effort `Ready=False` object status conditions.
- Done: runtime-authored success `Ready=True` is written only after the handler invocation and operation plan application succeed.
- Done: runtime-authored stale-generation `Ready=Unknown` makes it visible when status does not yet reflect the latest `metadata.generation`.
- `[v0.1-safety]` Define transient retry and backoff status conventions beyond current failure and exhaustion reasons.
- Done: define and implement durable `Ready=False` / `RetryExhausted` status distinct from transient runtime failure reasons.
- Done: represent retry exhaustion durably through a best-effort spawned status update so kube-runtime's synchronous error policy does not block on async status writes.
- Done: add SDK helpers for common condition/status patterns, including standard condition creation/upsert and Ready shortcut.
- Done: ensure generated CRD status schemas admit standard runtime-authored conditions when status conventions are enabled.
- Done: prove runtime-authored failure conditions in live reconcile e2e for apply conflict, status conflict, RBAC denial, and malformed output.
- `[v0.1-required]` Ensure TypeKro composition can consume the relevant status shape naturally.
- `[v0.1-wow]` Add TypeKro-native examples and live tests where `Ready`, `observedGeneration`, and domain status drive downstream resource composition.

## 4. Runtime Observability

Status: in progress
Difficulty: 8/10
Impact: 8/10

Purpose: make live operators diagnosable without reading framework internals.

Work:
- Done: add initial structured JSON reconcile logs with reconcile ID, handler ID, resource ref, bundle digest, runtime version, handler ABI, and operation summary.
- Done: add operation failure logs with operation index, kind, target ref, field manager when relevant, root cause, and prior completed operation progress.
- Done: include requeue count in structured operation summary logs.
- Done: move host structured log emission to `tracing`/`tracing-subscriber` JSON instead of hand-emitted JSON lines.
- Error chains that preserve root cause from handler, bridge, validation, and Kubernetes API failures.
- `[v0.1-safety]` Preserve enough structured error-chain context for source-map mapping and replay without embedding sensitive object payloads in logs by default.
- `[v0.1-safety]` Define and implement a structured error-chain taxonomy across handler, ABI, bridge validation, host preflight, Kubernetes API, capability, replay, and status-writer failures without leaking payloads by default. Difficulty: 8/10. Impact: 8/10.
- Source-map-aware handler error reporting for generated WASM/JS failures.
- Done: generated source-map/metafile artifact identity is recorded in manifests and replay artifacts before implementing frame remapping.
- Done: replay inspection enables Node's maintained source-map runtime when available and reports whether source-map runtime support was active during local replay execution.
- Done: generated dispatcher preserves thrown/rejected handler stack frames across the handler ABI instead of reducing failures to message-only strings.
- Done: Rust host exposes handler failure stack frames as structured `handlerFailed` source-mapping diagnostics and metadata-only replay artifacts redact raw frames while preserving frame count.
- Done: replay inspection has an executable source-map fixture proving maintained Node source-map runtime can map local generated-bundle failures back to TypeScript source paths when debug artifacts are present.
- Done: generated runtime images embed diagnostic JavaScript bundle/source-map artifacts and source maps are emitted without embedded source content by default.
- Done: Rust host uses the maintained `sourcemap` crate to map preserved generated JavaScript handler stack frames back to TypeScript source frames when `/handler/handler.js.map` is present.
- Use existing source-map tooling for generated JS/WASM error mapping; do not hand-roll source map parsing.
- Done: add initial opt-in replay artifacts for handler invocation, plan-validation, and operation-application failures using `APPLIK8S_REPLAY_ARTIFACT_DIR`.
- Done: default replay artifacts use metadata-only object snapshots, redacted operation summaries, and redacted error causes; full input/plan/error capture requires `APPLIK8S_REPLAY_INCLUDE_PAYLOADS=1`.
- Done: generated plain YAML and TypeKro Deployment synthesis can opt into replay artifacts from `runtime.replayArtifacts`, with explicit directory validation and separate full-payload opt-in.
- `[v0.1-required]` Define replay artifact retention assumptions.
- Done: expand replay artifacts and tooling until a handler invocation can be reproduced locally without cluster access for full-payload artifacts.
- Done: add a concrete local replay artifact inspection workflow that validates replay artifacts, summarizes correlation metadata, and verifies debug artifact digests against a local bundle.
- Done: add full local replay execution that consumes full-payload replay artifacts and the compiled JavaScript bundle without requiring cluster access.
- Done: ensure replay execution clearly distinguishes deterministic handler replay from non-replayable Kubernetes API side effects.
- `[v0.1-safety]` Define replay artifact retention, rotation, and access-control assumptions for clusters where replay payload capture is enabled.
- `[v0.1-safety]` Safe replay redaction policy for future capability descriptors and richer status/error payloads.
- `[v0.1-safety]` Add capability-aware replay redaction rules before enabling more real external capabilities.
- `[v0.1-safety]` Add replay artifact retention/rotation/access-control guidance and executable redaction fixtures for capability requests, SecretRef auth, status payloads, and source-map diagnostics. Difficulty: 7/10. Impact: 8/10.
- Done: initial replay artifacts carry reconcile/log/status correlation IDs without storing full Kubernetes object payloads by default.
- Done: add initial trace/reconcile correlation conventions that connect logs, status conditions, metrics dimensions, and replay artifact metadata without leaking object payloads.
- Done: add Rust host `/healthz` and `/readyz` endpoints plus generated Deployment liveness/readiness probes.
- Done: add initial OpenTelemetry metrics using maintained Rust OTEL crates, with optional OTLP export via standard `OTEL_EXPORTER_OTLP_*` environment variables and no hand-rolled metrics encoding.
- Done: record reconcile starts, failures, duration, and operation counts.
- Done: add OpenTelemetry metrics for retry scheduling/exhaustion decisions.
- Done: add OpenTelemetry reconcile traces with OTLP export, safe reconcile/resource/handler attributes, lifecycle phase events, failure status, retry attributes, and operation summary counts.
- `[post-v0.1]` Add metrics for queue depth once the runtime exposes trustworthy kube-runtime/controller signals.
- Done: add source-map frame remapping for handler failures using maintained source-map tooling and keep metadata-only replay artifacts source-content-free by default.
- Done: add an end-to-end source-mapped handler failure fixture that proves TypeScript source locations appear in user-facing diagnostics.
- Done: add live/runtime source-mapped handler failure diagnostics that point TypeScript application developers to source frames without requiring generated JavaScript inspection.
- Treat source-mapped TypeScript diagnostics as a top-tier developer-excellence frog: handler crashes, thrown errors, rejected promises, and replay execution should identify application source frames when source maps are available.
- `[v0.1-safety]` Add richer structured error chains that preserve root causes from handler, bridge, validation, and Kubernetes API layers without leaking object payloads by default.
- Done: handler timeout diagnostics surface through structured logs/status as `HandlerTimedOut`.
- Done: handler invocation uses Wasmtime async calls plus Tokio wall-clock timeout, and host imports must be async/cancellable rather than blocking runtime worker threads.
- `[v0.1-safety]` Unsupported external capability protocols remain fail-closed placeholders until their typed request/response and cancellation semantics are implemented.
- Done: replace placeholder reconcile metadata with real per-reconcile correlation values, including unique reconcile IDs and actual start timestamps in handler input, logs, status diagnostics, metrics, and replay artifacts where applicable.
- Done: make structured tracing fields query-friendly without requiring downstream systems to parse a nested serialized event payload for common dimensions such as operator, handler ID, resource ref, bundle digest, operation index, failure reason, retry decision, and operation summary counts.

## 5. API Honesty And Product Proof

Status: in progress
Difficulty: 7/10
Impact: 9/10

Purpose: ensure public surfaces and executable product stories do not imply maturity that the implementation has not earned.

Work:
- Done: convert the first placeholder character promises into real executable product-story tests covering SDK authoring/local testing, compiler artifact generation, and TypeKro consumption.
- `[v0.1-required]` Keep character tests as user-recognizable product promises, not implementation-detail unit tests or permanently failing scenario catalogs.
- Done: remove `operatorBundle()` and pre-compile callable `installResources` from the v0.1 SDK surface instead of retaining throwing placeholders; install synthesis remains compiler/TypeKro manifest-aware.
- Done: remove or complete remaining public API placeholders before they become accidental contract: compiler facade methods now stay out of the public surface until implemented.
- Done: canonical dispatcher `applyGraph()` renders graph adapter operation plans for proxy and context handlers, with adapter errors surfaced instead of a placeholder exception.
- Done: compiler planning rejects unsupported `packageName`, non-canonical handler ABI versions, caller-supplied adapter requirement overrides, and non-empty caller host-import allowlists instead of silently ignoring them.
- `[v0.1-safety]` Ensure remaining compiler options are honest: implement, reject, or explicitly mark unsupported options such as deterministic build policy, source-map policy, and portability enforcement.
- Done: reject ambiguous multi-handler registrations before artifact emission: only one handler may own a resource/event route, except disjoint declared `finalize` finalizers.
- Done: add regression tests that fail if public SDK placeholders or unsupported compiler options become silently ignored again.
- Done: generated dispatcher wraps thrown/rejected handler failures into the WIT result shape so the host can classify them as handler failures with preserved stack text.
- `[v0.1-required]` Keep product-story tests focused on correctness, excellence, and vision alignment, not broad feature completeness.

## 6. Developer Experience Golden Path

Status: in progress
Difficulty: 6/10
Impact: 8/10

Purpose: make the happy path feel obvious and low-friction.

Work:
- Done: decide CLI shape: v0.1 exposes thin `applik8s build`, `applik8s explain`, `applik8s replay inspect`, and `applik8s test` commands; `applik8s dev` and `applik8s package` remain explicitly out of v0.1.
- Done: keep default output predictable: `dist/applik8s`.
- Done: add one initial ImageJob tutorial tied to executable product-story tests.
- `[v0.1-wow]` Turn the ImageJob tutorial into a polished end-to-end walkthrough with authoring, local test, build, live deploy, status inspection, source-mapped failure, replay inspection, and cleanup.
- Done: add an initial TypeKro tutorial tied to executable adapter vertical tests.
- Done: add initial generated-artifact walkthrough docs for plain YAML, TypeKro install, and GitOps consumption.
- Done: document the failure model for retries, partial effects, finalizers, status conflicts, SSA conflicts, RBAC denial, and malformed handler output in the reconciliation contract and runtime diagnostics guide.
- Done: document the security model in `docs/security-model.md`, including declared capabilities, host import policy, secret references, WASM sandbox boundaries, and what is not sandboxed.
- `[v0.1-required]` Improve generated artifact names and layout enough that users can understand `dist/applik8s` without reading compiler code.
- `[v0.1-required]` Make compile and runtime errors actionable.
- Done: make source-mapped handler failures actionable enough that TypeScript application developers do not need to inspect generated JS/WASM by default.
- `[v0.1-wow]` Add one excellent golden-path tutorial that proves the core promise end-to-end: typed CRD, proxy handler, generated artifacts, local test, live deploy, status, and cleanup.
- Done: make the ImageJob tutorial lead with streamlined proxy semantics plus real SDK-backed work: status assignment, finalizer add/remove, typed child resource apply/delete through the golden-path `job.k8s.ConfigMap(...)` factory, Events, and S3-compatible object processing in one concise handler.
- Done: add an executable product-story assertion that the primary documented handler shape stays aligned with the real `examples/imagejob.ts` API surface.
- Done: ensure the documented one-command build path in the golden path remains covered by CLI regression tests and release gates.
- Done: make the generated-artifact walkthrough connect each tiny TypeScript handler operation to generated YAML, RBAC/runtime validation, status/events/requeue/finalizer behavior, and manifest routing evidence.
- Done: local `testOperator()` supports honest `expectManifest`, `expectRbac`, `expectSchema`, and `expectExternalEffect` assertions for locally knowable metadata/status without pretending to prove live Kubernetes acceptance.
- Done: local `testOperator()` supports `expectPatch`, `expectDelete`, and `expectFinalizer` so golden-path tests can assert every stable operation kind without inspecting raw plans.
- Done: `examples/imagejob.ts` is the canonical golden-path source consumed by the product-story character test, compiler artifact test path, TypeKro adapter test, and docs.
- Done: upgrade the canonical ImageJob story from placeholder output URLs to real AWS S3 SDK reads/writes against S3-compatible storage, with local fixture tests and Ministack-backed live proof.
- Done: teach the generic synth/deploy workflow in the README: `applik8s build`, inspect `dist/applik8s`, run the generated apply script locally, set `APPLIK8S_IMAGE`/`APPLIK8S_PUSH_IMAGE` for remote clusters, and apply CR instances with `kubectl`.
- Done: add `docs/imagejob-golden-path.md`, `docs/generated-artifacts.md`, and `docs/replay-debugging.md` as user-facing walkthroughs tied to executable surfaces.
- Done: add a thin `applik8s` CLI wrapper for build, diagnostic explain, replay inspect, and test commands over existing compiler/replay/Vitest behavior.
- Done: add initial docs for plain YAML, TypeKro installation, GitOps consumption, replay artifacts, and security posture.
- Done: add a minimal CLI only after the build/runtime contracts are stable enough that the CLI is a thin wrapper, not a second product surface.
- `[v0.1-required]` Expand generated-artifact docs so the operator manifest, runtime image, CRDs, RBAC, Deployment, replay artifacts, and fail-closed unsupported features are explained from the user's point of view.
- `[v0.1-required]` Make runtime timeout, cancellation, compatibility, and capability-denial errors actionable in status/log diagnostics and user docs.
- Done: add a concise golden-path diagnostic guide that maps common runtime reasons such as `ApplyFailed`, `UndeclaredPermission`, `HandlerTimedOut`, and `InvalidRuntimePayload` to fixes.
- `[v0.1-required]` Keep CLI/docs polish behind correctness, but do not let runtime sophistication become inaccessible to TypeScript application developers.
- Done: add adversarial SDK/local harness normalization tests for mixed proxy/explicit handler results and malformed explicit status returns.
- Done: add public package/release-readiness work once the API is honest enough to publish: package metadata, exports, semver posture, release notes, and stabilization boundaries.
- `[post-v0.1]` Add a polished failure/replay first-run chapter that intentionally breaks the ImageJob handler, shows source-mapped TypeScript diagnostics, inspects a replay artifact, and explains how to fix the failure without reading generated JavaScript. Difficulty: 6/10. Impact: 8/10.

## 7. TypeKro Polish

Status: v0.2 release slice complete; broader polish continues after v0.2
Difficulty: 8/10
Impact: 8/10

Purpose: make operators feel like first-class TypeKro components.

Work:
- Done: hide remaining internal seams in `asComposition()` for the v0.1 install-composition path.
- Done: document and stabilize direct/kro readiness behavior as part of the integrated TypeKro UX.
- Done: preserve TypeKro graph teardown semantics for operation-target deletes, including reverse-topological deletion and resource scopes where applicable.
- Done: add vertical tests proving `ctx.delete(typeKroTarget)` deletes dependents before dependencies and preserves delete options through handler/proxy and generated-dispatcher normalization.
- Done: add TypeKro operation-target apply/delete e2e proving live runtime operation-target semantics against Kubernetes resources.
- Done: make TypeKro status composition consume runtime `Ready`/`observedGeneration` conventions naturally in live compositions.
- Done: add a TypeKro status-composition contract test proving graph status projections can be mapped into handler status without relying on static fallback readiness.
- Done: add TypeKro-native live status composition proof where operator CR status drives a downstream TypeKro resource without static fallback readiness.
- Done: make callable operator install/status ergonomics match the public product phrase for the v0.1 `typeKro.composition(...)` path: operators install like components, CRDs instantiate like resources, statuses compose like TypeKro resources.
- Done: make the integrated TypeKro-facing golden path use one package: TypeKro factories, applik8s-wrapped `kubernetesComposition`, resource listeners, operator install, CRD factory usage, and status composition in one user experience.
- Done: `[v0.2-typekro]` Make the flagship operator install story direct-call authoring: `const pipeline = imagePipeline({ namespace, replicas })` inside applik8s `kubernetesComposition(...)`, followed by `pipeline.imageJob(...)` and status composition.
- Done: `[v0.2-typekro]` Add compile-time lowering for operator install bindings captured in applik8s TypeKro compositions, with diagnostics when compiled artifacts, manifests, runtime metadata, or CRD factories cannot be resolved.
- Done: make TypeKro operation targets inside applik8s handlers public v0.1 surface through ergonomic aliases: `typeKro.operationTarget()`, `typeKro.targetFactory()`, `typeKro.graphAdapter()`, and `typeKro.composition()`, while preserving precise lower-level aliases for integration authors.
- Done: add API docs, public type inference coverage, character-test language, and adapter vertical tests for the ergonomic TypeKro handler-target surface.
- Done: add live validation for `ctx.apply(typeKroTarget)` and `ctx.delete(typeKroTarget)` semantics before announcing this as a release-highlight path.
- Done: prove RBAC inference, reverse-topological deletion, status mapping, and failure diagnostics through shared compiler/runtime gates rather than adapter-only tests.
- Done: reduce noisy static-status fallback warnings where practical and document remaining TypeKro fallback analyzer messages as expected for unsupported status-builder patterns.
- Done: add examples for operator install, CRD factory usage, status composition, TypeKro factory re-exports, and listener-backed composition authoring.
- Done: keep TypeKro integration as an extension seam, not a core dependency.
- Done: integrate the upstream TypeKro KRO-factory lifecycle seam for generated-CRD prerequisites through public `kroPrerequisites.resources`; applik8s does not depend on private TypeKro internals.
- Done: build a TypeKro-native live tutorial where an applik8s operator is installed as a composition, CRD instances are created through generated factories, observed `Ready`/domain status drives downstream TypeKro resources, and TypeKro resource listeners reconcile external watched resources. Difficulty: 9/10. Impact: 10/10.
- Done: expose instance-scoped `.on.*` handlers on CRD resources returned from direct-call operator install bindings, e.g. `const image = pipeline.imageJob(...); image.on.reconcile(handler)`, grouped by the enclosing wrapped `kubernetesComposition(...)` or an explicit operator/group override.
- Done: let composition authors add generated-CRD handlers outside the original `sdk.operator({ handlers: [...] })` block, while preserving owned-CRD semantics, scoped watches, RBAC inference, and duplicate route diagnostics.
- Done: `[v0.2-typekro]` Add a live direct-call composition proof where `applik8s build --typekro` compiles a mixed TypeKro/operator entrypoint, generated resources install the operator, and the generated CRD instance reconciles on a pinned Kubernetes context.
- Done: `[v0.2-typekro]` Harden mixed TypeKro/operator entrypoint compilation for self-contained handlers by using a static nested dispatcher instead of importing TypeKro's Node-only composition runtime into the WASM handler bundle.
- Done: add a TypeKro-native resource listener bridge so TypeKro resource instances expose applik8s-compatible `.on.reconcile`, `.on.created`, `.on.updated`, `.on.deleted`, `.on.finalize`, and `.on.statusChanged` handlers without requiring users to define duplicate applik8s CRDs.
- Done: default TypeKro-backed listener grouping to the enclosing applik8s-wrapped `kubernetesComposition`, so handlers declared on resource instances in one composition lower into one generated operator manifest/RBAC/runtime bundle.
- Done: support an explicit operator/grouping argument on TypeKro-backed listener registration, e.g. `deployment.on.updated(platformOperator, handler)`, so users can force grouping across composition boundaries or resolve ambiguous grouping instead of relying on hidden global registration.
- Done: make TypeKro listener registration instance-addressed by namespace/name when the TypeKro resource instance exposes concrete metadata; avoid misleading factory-level `.on.*` semantics.
- Done: `[v0.2-typekro]` Make generated TypeKro build artifacts deploy KRO graphs safely with `typekro/apply.sh`: generated CRDs first, wait for establishment, KRO `ResourceGraphDefinition` resources next, then retry remaining resources while KRO-generated APIs and client discovery settle.
- Done: add finite and selector-scoped listener groups through `Resource.instances([...])`, `Resource.where(selector)`, and `typeKro.resources([...])`.
- Done: infer watch/list/read/status/finalizer/event RBAC from TypeKro-backed listener sources and prove those permissions through compiler gates, generated manifest tests, and live handler-routing e2e.
- Done: add TypeKro listener authoring character scenarios plus executable vertical/generated/live tests for registration-only form, operator-grouped form, duplicate scope rejection, addressed/selector watch routing, and handler grouping diagnostics.
- Done: add umbrella-package exports for `@applik8s/applik8s/factories` and `@applik8s/applik8s/typekro`, including package export maps, type declarations, and bundle tests.

## 8. Schema And CRD Correctness

Status: in progress
Difficulty: 9/10
Impact: 10/10

Purpose: ensure TypeScript types, runtime validation, and Kubernetes structural OpenAPI schemas describe the same contract.

Work:
- Harden ArkType-to-Kubernetes structural OpenAPI conversion, including optional, nullable, enum, array, map, and object behavior.
- Done: add SDK runtime parity coverage for ArkType optional fields, scalar enums, arrays, maps, nested objects, nullable unions, and boolean literals, with unsupported emitted schemas failing closed before validation.
- Done: normalize safe ArkType JSON Schema dialect output into the supported structural subset before runtime validation and artifact emission: nullable `anyOf` pairs become `nullable`, scalar `const` becomes single-value `enum`, and scalar `enum` output gets an inferred type.
- Fail closed at build time for schema forms Kubernetes cannot represent safely.
- `[v0.1-safety]` Add compatibility tests for generated CRDs against Kubernetes structural schema requirements.
- Done: add opt-in Kubernetes-apiserver-backed CRD schema acceptance e2e using server-side dry-run against generated CRDs.
- Done: treat API-server-backed CRD schema acceptance as a quality gate before broad schema feature expansion.
- Use existing JSON Schema/OpenAPI/Kubernetes validation libraries where possible for validation and golden checks; keep only product-specific ArkType-to-Kubernetes translation custom.
- Done: factor Kubernetes structural OpenAPI validation and normalization into one shared compiler schema gate consumed by both plain YAML and TypeKro synthesis, so artifact adapters cannot drift silently.
- Done: ensure status subresources, pruning behavior, and unknown-field behavior are explicit and tested, including fail-closed rejection of `x-kubernetes-preserve-unknown-fields: true` until retention semantics are designed.
- `[v0.1-safety]` Add adversarial schema fixtures for unsupported unions, nullable/optional mismatches, map/list schemas, nested objects, status conventions, and Kubernetes pruning behavior.
- Done: preserve malformed ArkType-emitted nested schema shapes through normalization so diagnostics report them instead of silently erasing unsupported properties.
- Done: add compiler/YAML fixtures proving safe ArkType enum, const, nullable, array, map, and nested object output emits structural CRD OpenAPI, while unsafe mixed unions still fail before CRD emission.
- Done: add TypeKro adapter fixtures proving the same ArkType-normalized structural schemas survive TypeKro CRD synthesis and unsafe mixed unions fail through the shared schema gate.
- Done: add storage-version and conversion-webhook design notes before supporting multi-version CRDs beyond simple served/storage metadata.
- Done: manifest generation and validation fail closed for multi-version CRDs and conversion webhooks until conversion, storage migration, and rollback compatibility are implemented.
- `[v0.1-safety]` Add tests for generated CRD OpenAPI behavior around required fields, additionalProperties, oneOf/anyOf/allOf rejection, nullable fields, arrays, maps, nested objects, metadata preservation, status subresource shape, and Kubernetes list-map conditions.
- `[v0.1-safety]` Expand API-server-backed CRD schema acceptance with more focused fixtures once the schema matrix grows.
- `[v0.1-safety]` Keep the schema adapter boundary neutral so future schema systems can integrate without changing the operator model.
- Treat deep ArkType-to-structural-OpenAPI correctness as a top-tier frog: TypeScript types, runtime validation, and Kubernetes schema must not diverge silently.
- Done: harden Kubernetes structural schema validation for forbidden composition keywords, tuple arrays, invalid `additionalProperties`, invalid `nullable` usage, malformed Kubernetes list-map extensions, missing object property schemas, and unsafe defaulting/pruning assumptions.
- Done: harden scalar enum validation so malformed, empty, non-scalar, missing-type, and type-inconsistent enum schemas fail closed before artifact emission.
- Done: harden Kubernetes list-map validation so merge-key fields must exist and be required on array item schemas, preventing optional identity keys from silently producing misleading CRD merge behavior.
- Done: add golden schema fixtures that prove accepted schemas preserve map/list/object/status semantics and rejected schemas fail before artifact emission.
- Done: add TypeKro adapter regression coverage proving structural schema hazards fail closed through the same schema gate as plain YAML.
- `[v0.1-safety]` Keep every generated-artifact adapter on the shared structural schema gate; future Helm/GitOps/OCI emitters must not copy or weaken CRD schema validation.
- `[v0.1-safety]` Keep source maps and diagnostics strong, but treat schema correctness as the foundation for CRDs-as-durable-domain-state.
- `[post-v0.1]` Define and eventually implement CRD multi-version, conversion webhook, storage migration, and rollback compatibility semantics; keep current fail-closed behavior until that contract is real.

## 9. ABI And Contract Maturity

Status: in progress
Difficulty: 8/10
Impact: 9/10

Purpose: make independently generated bundles and runtime hosts compatible over time.

Work:
- Done: Rust operator host validates `spec.handlerAbi` against supported handler ABI `applik8s.handler/v1alpha1` and fails closed on missing or unsupported declarations.
- Done: Added a persisted generated bundle fixture test against the current runtime host.
- Done: Rust operator host validates `spec.requiresRuntime` against the host runtime semver before startup/reconcile and fails closed on missing, invalid, or incompatible declarations.
- Done: document contract evolution policy in `docs/contract-evolution.md`, including manifest version, handler ABI, runtime semver, fixture policy, and fail-closed behavior.
- Done: add explicit handler ABI evolution fixtures for timeout/cancellation, host imports, optional runtime fields, and an incompatible future ABI rejection case.
- Done: add manifest-version compatibility checks separately from handler ABI and runtime semver checks; Rust host rejects missing, invalid, and unsupported operator manifest apiVersions before trusting spec fields.
- `[v0.1-safety]` Expand migration/compatibility fixture tests across future bundle/runtime versions, including incompatible handler ABI, manifest version, and CRD schema evolution cases.
- `[post-v0.1]` Add CRD schema evolution compatibility fixtures before supporting multi-version CRDs or conversion webhooks.
- Done: add a persisted bundle compatibility matrix covering older/current/future manifest versions, handler ABIs, runtime requirements, host import declarations/evolution, and owned CRD status metadata. Difficulty: 8/10. Impact: 9/10.
- `[v0.1-safety]` Add explicit ABI migration fixtures for optional field additions, required field additions, host import evolution, and incompatible output schema changes before introducing `v1beta1`. Difficulty: 9/10. Impact: 9/10.
- Done: record bundle digest, source digest, compiler version, handler ABI, and runtime requirement annotations on generated Kubernetes resources and operator pod templates for audit.

## 10. Security And Capability Enforcement

Status: in progress
Difficulty: 9/10
Impact: 9/10

Purpose: ensure handlers only do what the operator contract declares.

Work:
- `[v0.1-safety]` Strengthen runtime capability enforcement.
- `[v0.1-safety]` Ensure undeclared external access is impossible or explicitly denied.
- Done: define initial SecretRef handling and prevent embedded secret material by default for supported HTTP capabilities.
- Done: define and enforce ambient filesystem/network assumptions for handler WASM execution through build checks, ComponentizeJS feature controls, and fail-closed host imports.
- Done: generated manifests declare WASM host imports and Rust host validates actual component imports against the allowlist before startup/invocation.
- Done: harden compiler build checks for Node-native runtime assumptions, dynamic module loading, absolute environment-specific paths, common local/cloud credential files, and obvious hardcoded secret material.
- Done: implement the first real external capability host import for opt-in `auth:none` HTTP JSON capabilities through `applik8s.capability/v1alpha1`, with redacted audit logs and mutation idempotency-key enforcement.
- Done: generated dispatcher exposes declared capability descriptors as clients that call the host protocol only when the ComponentizeJS WIT import is supplied; local/no-host execution still fails closed.
- Done: Rust `capability-request` host import returns structured JSON responses and keeps unsupported capability execution denied.
- `[v0.1-safety]` Preserve the operation-plan model when adding capabilities; external effects must be typed, cancellable, auditable host protocols rather than arbitrary handler escape hatches.
- `[post-v0.1]` Define capability manifest schema for external cloud/database/queue/object-store/identity access, including secret refs, audit metadata, and generated policy/RBAC implications.
- Done: define and implement bounded retry and `Idempotency-Key` header propagation for the initial `auth:none` HTTP JSON capability host protocol.
- Done: reject unsafe capability timeout and retry policy during manifest generation, matching host bounds before bundles can be emitted.
- Done: generated dispatcher and runtime contract propagate `reconcileId` on capability requests, reject declared mutation capability calls without handler-provided idempotency keys before the host import, and fail closed on malformed successful host responses.
- `[post-v0.1]` Define per-capability cancellation and broader auth semantics before allowing additional live external capability effects beyond the supported HTTP SecretRef path.
- Done: implement secret-backed HTTP capability auth using Kubernetes Secret references, generated least-privilege Secret RBAC, strict redaction, and fail-closed missing/malformed secret behavior.
- Done: preserve explicit SDK capability timeout values, including invalid values such as `0`, so manifest validation rejects them instead of silently treating them as omitted.
- `[post-v0.1]` Define custom HTTP auth header/scheme descriptors separately from the initial narrow `Authorization: Bearer <secret>` SecretRef behavior.
- Done: reject unsupported capability auth descriptor types during manifest generation, including untyped/casted custom auth metadata, until custom HTTP auth headers and schemes have explicit semantics.
- Done: define durable external-effect guidance: intent, idempotency key, observed result, and failure state should live in Kubernetes status or related CRDs when correctness depends on the external effect.
- Done: add SDK status helpers for durable external-effect records keyed by capability name and idempotency key, including request/response digests, phase, observed time, and optional condition.
- Done: generated manifests normalize declared capability names, record disabled live-execution posture, and include audit/redaction/idempotency metadata before any real external effects are enabled.
- Done: manifest generation rejects unsupported live capability execution/protocol declarations until the Rust host implements the external capability protocol.
- Done: add build-time checks for likely captured local credentials, environment-specific absolute paths, unsupported filesystem/environment/raw-network assumptions, and unsupported native modules.
- Done: add initial policy/admission-facing validation metadata for declared capabilities, RBAC, runtime image provenance posture, and bundle compatibility.
- Done: generated YAML and TypeKro install resources annotate RBAC posture with mode, least-privilege review flag, and rule count for admission/policy inspection.
- Done: detect likely local credential or secret capture during bundling where feasible, including common kubeconfig, cloud credential, dotenv, SSH, npm, Docker, and token/private-key patterns.
- `[v0.1-safety]` Add provenance, SBOM, signing, and verification plan that is honest about v0.1 metadata-only posture.
- Done: generated manifests and deployed resource annotations explicitly record the current supply-chain posture as unsigned, no SBOM, no provenance, metadata-only admission verification.
- `[post-v0.1]` Add concrete SBOM/provenance/signing artifact fields and verification enforcement only after choosing supported tooling and verification semantics.
- Done: define admission/policy metadata annotations for timeout, runtime ABI, runtime requirement, host imports, declared capabilities, capability protocols, live execution, redaction, and idempotency posture so clusters can inspect unsafe bundles before rollout.
- `[post-v0.1]` Choose maintained tooling for SBOM/signing/provenance/admission integration, then move from honest metadata to verifiable artifacts and enforceable policy.
- `[post-v0.1]` Select and integrate maintained SBOM/signing/provenance tooling, then emit verifiable artifacts and update admission annotations only when verification is real. Difficulty: 9/10. Impact: 9/10.
- `[post-v0.1]` Add admission-policy verification fixtures for unsigned/no-SBOM/no-provenance bundles, signed bundles, declared capabilities, runtime compatibility, and least-privilege RBAC posture. Difficulty: 8/10. Impact: 8/10.
- Done: document the runtime sandbox boundary precisely, including what WASM/ComponentizeJS/host imports do and do not isolate.
- Done: document that fail-closed capability placeholders are a safety boundary, not yet a usable external effects feature.
- `[post-v0.1]` Define the production credential and auth posture for direct SDK/fetch examples, including how local emulator credentials differ from AWS/cloud credentials and when authors should prefer declared host capabilities. Difficulty: 7/10. Impact: 8/10.
- `[post-v0.1]` Decide whether direct SDK/fetch should support optional manifest-declared endpoint/auth/audit metadata so teams can keep SDK ergonomics while gaining policy inspection, redaction posture, and idempotency guidance. Difficulty: 9/10. Impact: 9/10.
- `[later]` Align with policy/admission ecosystems later.

## 11. Operational Maturity

Status: in progress
Difficulty: 8/10
Impact: 8/10

Purpose: make generated operators behave predictably under real controller lifecycle and rollout conditions.

Work:
- Done: add Lease-based leader election using `kube-lease-manager`, including leadership-driven readiness and controller stream start/stop.
- Done: document and enforce the current explicit single-replica/single-worker concurrency contract while real leader election and controller concurrency policy remain unavailable.
- Done: fail closed for `deployment.replicas > 1` at compiler/YAML/TypeKro synthesis unless leader election is explicitly enabled.
- Done: validate `spec.runtime.leaderElection.enabled` in generated manifests and Rust host compatibility validation before controller startup.
- Done: define and implement basic health/readiness behavior separately from Deployment rollout readiness.
- Done: define and implement initial production-oriented retry/backoff policy for handler and Kubernetes API failures using kube-runtime error policy plus a maintained backoff crate.
- Done: surface retry/backoff decisions through structured logs and OpenTelemetry metrics.
- `[v0.1-safety]` Surface retry/backoff decisions through durable status conventions where safe.
- Done: add initial graceful shutdown behavior using Tokio signal handling; shutdown marks readiness false, signals the probe server to drain, and drops kube-runtime controller streams.
- Done: define readiness behavior during shutdown and failed bundle/runtime compatibility validation; readiness stays false until compatibility/import/controller construction succeeds and flips false during shutdown.
- `[post-v0.1]` Add upgrade and rollback semantics for runtime image changes, handler ABI changes, and CRD schema evolution.
- `[post-v0.1]` Add executable rollout/rollback compatibility checks for runtime image changes, handler ABI changes, manifest evolution, CRD storage-version changes, and external-effect posture. Difficulty: 9/10. Impact: 9/10.
- `[post-v0.1]` Define how generated Deployments roll forward/back when runtime image tags are digest-derived and bundle compatibility changes.
- `[post-v0.1]` Define CRD storage-version and conversion compatibility rules before implying rollback safety across schema changes.
- `[v0.1-required]` Define uninstall semantics that clearly distinguish controller removal, retained CRDs, retained instances, and destructive domain-data deletion in generated docs/artifacts.
- `[post-v0.1]` Turn upgrade/rollback/uninstall posture into executable compatibility checks and generated user-facing guidance; do not imply rollback safety across unsafe CRD storage/schema/external-effect changes.
- Done: generated install resources annotate CRD storage version, conversion strategy, storage-migration posture, rollback safety, and uninstall/delete-domain-data posture for audit/policy tooling.
- `[v0.1-safety]` Add e2e coverage for restart/resync and minimal rollout safety; keep deeper multi-replica behavior post-v0.1 unless needed for the public demo.
- Done: generated operators do not default to or imply HA/multi-replica safety; unsafe multi-replica requests are rejected unless the Lease-based leader-election contract is configured.
- Done: unsupported `runtime.concurrency.workerCount`, `maxInFlightPerResource`, and `maxQueueDepth` settings fail closed instead of being silently ignored.
- Done: add handler timeout enforcement using Wasmtime epoch interruption so stuck handlers cannot block reconcile workers indefinitely.
- Done: define initial per-capability retry, idempotency, and timeout semantics for `auth:none` HTTP JSON capabilities.
- `[post-v0.1]` Define per-capability cancellation and richer protocol semantics before allowing additional live external capability effects.
- `[post-v0.1]` Add multi-replica safety/failover e2e for the Lease-based leader-election implementation.
- `[v0.1-required]` Add generated operator lifecycle guidance for startup, readiness, shutdown, leader failover posture, upgrade/rollback limitations, and uninstall/data-retention semantics. Difficulty: 6/10. Impact: 8/10.
- Done: add leader-election implementation notes in `docs/leader-election.md`, comparing a `kube-leader-election` dependency against direct Lease API implementation before enabling `replicas > 1`.

## 12. Packaging And Distribution

Status: in progress
Difficulty: 6/10
Impact: 6/10

Purpose: distribute the same underlying operator bundle through multiple Kubernetes-native packaging channels.

Work:
- `[v0.1-required]` Keep plain YAML as the baseline artifact.
- `[post-v0.1]` Add OCI bundle/image story.
- `[v0.1-required]` Add GitOps-friendly output and docs for committing/reviewing generated YAML without divergent runtime semantics.
- `[v0.1-safety]` Ensure generated artifacts remain a single underlying operator definition consumable by YAML, TypeKro, GitOps, and future OCI packaging without divergent behavior.
- `[post-v0.1]` Harden and test remote-registry deployment workflows across local Docker-backed clusters and remote clusters, including generated image tags, push behavior, Deployment patching, image pull policy, and diagnostics when the cluster cannot pull the runtime image. Difficulty: 7/10. Impact: 8/10.
- `[post-v0.1]` Consider Helm, Kustomize, and OLM once the artifact model is stable.
- `[v0.1-safety]` Keep deployment orchestration out of core.
- `[v0.1-safety]` Track feature completeness explicitly without allowing packaging breadth to outrun reconciliation, status, observability, and security correctness.

## 13. Explicitly Out Of v0.1

Status: release boundary
Difficulty: 5/10
Impact: 10/10

Purpose: make the first public release focused, honest, and free of private strategy.

Work:
- `[v0.1-safety]` Keep public v0.1 limited to the applik8s author/test/build/deploy/diagnose/TypeKro path.
- `[v0.1-safety]` Do not publish multi-cluster application movement or disaster-recovery APIs, docs, examples, tests, packages, or demos as part of the v0.1 release surface.
- `[v0.1-safety]` Do not publish private research packages or product-story tests as part of the v0.1 release surface.
- `[v0.1-safety]` Do not use private product names, domains, package scopes, repository orgs, or CRD API groups in public v0.1 artifacts.
- Done: public examples and tutorials use `media.applik8s.dev` API groups and `@applik8s/*` package imports.
- Done: release readiness checks fail on private branding and workload-mobility terms in public release files.
- Done: move internal-only packages out of the public tree rather than relying only on package-publish exclusions.
- Done: release readiness fails if internal-only package paths reappear in the public release tree.

## 16. Public Release Readiness

Status: ready for v0.1.0
Difficulty: 7/10
Impact: 9/10

Purpose: make v0.1 installable, understandable, versioned, and honest for public users.

Work:
- Done: decide public package names and exports for the umbrella package and subpackages: SDK, compiler, testing, TypeKro adapter, runtime contract, and CLI.
- Done: remove `private: true` from packages intended for publication and add package metadata: description, license, repository, files, exports, and bin where applicable.
- Done: define v0.1 semver posture, public/experimental/internal surfaces, and generated-bundle compatibility in `docs/stabilization-boundary.md`, `docs/contract-evolution.md`, and `RELEASE_NOTES.md`.
- Done: add release notes for v0.1 that state the exact supported path: author, local test, build, deploy, diagnose, and TypeKro install boundaries.
- Done: add a stabilization boundary document covering `crd()`, `operator()`, proxy handlers, context handlers, operation plans, capabilities, manifests, runtime contract, and generated artifacts.
- Done: add a publishing dry-run workflow that verifies package contents, exports, CLI bin, generated artifacts, and no accidental private/internal files.
- Done: add an automated release preflight that checks publishable package metadata, local dependency ranges, and required public docs before publishing.
- Done: decide v0.1 runtime image posture: tutorials build locally from generated artifacts; published image support is not promised until build/publish evidence is captured.
- `[post-v0.1]` Add automated changelog generation and signed release artifacts after the first manual release process is proven.

## 17. CI, Quality Gates, And Kubernetes Compatibility

Status: ready for v0.1.0
Difficulty: 8/10
Impact: 9/10

Purpose: make the release process trustworthy and repeatable without requiring every contributor to run a full cluster matrix locally.

Work:
- Done: define and script required local gates: typecheck, lint, implemented Vitest suite, character tests, Rust workspace tests, runtime contract check, release-readiness checks, and CLI build smoke coverage.
- Done: define and script pre-release gates: local gates plus generated-artifact, CRD schema acceptance, live reconcile, TypeKro deploy, live adversarial, and partial-failure E2E against an explicit local Kubernetes context.
- Done: make opt-in E2E skips explicit and add a manual release-evidence workflow that requires live prerelease gates when cluster credentials/context are configured.
- Done: add CI artifact retention for generated `dist/applik8s` and artifact listings in the release-evidence workflow; logs, replay artifacts, source maps, and Kubernetes events on live failure still need richer capture.
- Deferred: formal E2E flake policy can mature post-v0.1; current release evidence does not use retries to hide reconciliation failures.
- Done: define v0.1 Kubernetes compatibility as evidence-based for the tested OrbStack `orbstack` target, with server version `v1.33.5+orb1`; broader minimum-version claims stay out of v0.1 until matrix evidence exists.
- Deferred: a Kubernetes compatibility matrix is post-v0.1; v0.1.0 documents evidence-based compatibility for the tested OrbStack `orbstack` target.
- `[post-v0.1]` Expand CI to run against multiple Kubernetes distributions and versions.
- `[post-v0.1]` Add nightly stress/adversarial suites that are not release-blocking until stable.

## 18. Performance And Scale

Status: ready for v0.1.0
Difficulty: 7/10
Impact: 7/10

Purpose: prevent v0.1 from feeling impressive only on tiny demos while avoiding premature optimization.

Work:
- Done: establish local ImageJob build and artifact-size baseline metrics; runtime image size, cold invocation, live reconcile latency, and pod memory still require the pinned live pre-release run.
- Done: document expected v0.1 scale boundaries: number of owned CRDs, watched resources, object size, bundle size, and local-cluster assumptions.
- Done: add a smoke performance test that reconciles enough sample objects to catch pathological O(n^2) behavior in dispatcher, manifest lookup, or status writing.
- Deferred: bundle-size regression thresholds are post-v0.1; v0.1.0 captures generated artifact/package size evidence without claiming scale guarantees.
- `[post-v0.1]` Benchmark queue depth, controller concurrency, watch cardinality, cache behavior, and multi-replica leader-election failover once concurrency policy exists.
- `[post-v0.1]` Add sustained soak tests with replay artifact rotation and metrics export enabled.

## 19. Documentation, Examples, And Product Positioning

Status: ready for v0.1.0
Difficulty: 6/10
Impact: 9/10

Purpose: make v0.1 legible, exciting, and honest to developers encountering the project for the first time.

Work:
- Done: write a top-level README that explains the product in one minute, shows the ImageJob example, states the v0.1 maturity boundary, and links to the tutorial/docs.
- Done: produce `docs/first-run.md` and the ImageJob guide as the canonical first-run experience.
- Done: edit public docs so the first impression leads with tiny TypeScript semantics, then inspectable Kubernetes artifacts, fail-closed runtime validation, and TypeKro composition proof.
- Done: add a docs consistency pass that checks README, ImageJob guide, API reference, TypeKro guide, release notes, and troubleshooting describe the same streamlined supported path.
- Done: produce the initial TypeKro guide as the proof that operators install and compose like resources.
- Done: add API reference docs for `crd()`, `operator()`, proxy handlers, context handlers, status helpers, capabilities, testing harness, compiler CLI, generated artifacts, and runtime diagnostics.
- Done: add troubleshooting docs for build failures, schema failures, live deploy failures, RBAC failures, SSA conflicts, status conflicts, handler timeouts, capability denial, and replay debugging.
- Done: add comparison/positioning docs against Kubebuilder, Operator SDK, Kopf, Metacontroller, Pulumi/cdk8s, Dapr/Knative, and TypeKro.
- Done: add contribution docs, test taxonomy, release gates, coding standards, and character-test guidance.
- Done: add security disclosure and vulnerability reporting docs before public release.
- Deferred: additional serious examples beyond ImageJob are post-v0.1 so the first release stays narrow and excellent.
- `[post-v0.1]` Build a larger example catalog only after the first three public stories are excellent.

## 20. Capability Roadmap Sequencing

Status: ready for v0.1.0
Difficulty: 8/10
Impact: 8/10

Purpose: make external effects powerful without compromising the operation-plan safety model.

Work:
- Done: document the v0.1 capability boundary: supported HTTP JSON host protocol, `auth:none`, SecretRef bearer auth, idempotency requirements, timeout/retry bounds, redaction, and unsupported capability kinds.
- Deferred: richer executable redaction fixtures for logs, status, replay metadata, and full-payload replay posture are post-v0.1 hardening.
- Done: missing, malformed, or unauthorized SecretRefs fail closed with actionable diagnostics in local/host/live tests.
- Deferred: safe HTTP capability examples are post-v0.1 unless they can avoid distracting from the Kubernetes operation-plan story.
- `[post-v0.1]` Define custom HTTP auth headers and schemes.
- `[post-v0.1]` Define cloud API capability descriptors and host protocols.
- `[post-v0.1]` Define database, queue, object store, and identity capability descriptors and host protocols.
- `[post-v0.1]` Define per-capability cancellation, audit event schemas, status conventions, and generated policy/RBAC implications before enabling live effects.

## 21. Future Surface Decisions

Status: ready for v0.1.0
Difficulty: 6/10
Impact: 6/10

Purpose: make explicit what v0.1 does not include so users do not infer accidental promises.

Work:
- Done: document that v0.1 does not support generated typed Kubernetes clients beyond CRD factories and TypeKro CRD factories.
- Done: document that validating/mutating webhooks are out of v0.1 scope.
- Done: document that `applik8s dev` remains post-v0.1.
- Done: document that `applik8s package` remains post-v0.1 behind OCI/Helm/Kustomize design.
- `[post-v0.1]` Design generated clients, admission webhooks, dev-loop hot reload, package distribution, and extension/plugin APIs only after the core v0.1 path is excellent.

## 22. Governance And Community

Status: ready for v0.1.0
Difficulty: 5/10
Impact: 7/10

Purpose: make the project safe and welcoming to adopt or contribute to after v0.1 goes live.

Work:
- Done: add license, code of conduct, contributing guide, security policy, and issue templates.
- Done: add design decision records for major product boundaries: WASM runtime, operation-plan-only effects, fail-closed capabilities, TypeKro extension seam, runtime image posture, and packaging posture.
- Done: define maintainer policy for accepting new public APIs: every new promise needs docs, tests, compatibility notes, and release-note coverage.
- `[post-v0.1]` Add extension authoring guidance once extension seams are stable enough for external contributors.

## Execution Rule

Do not add broad new surface area until the current reconciliation contract is executable through focused unit, vertical, and e2e tests.

### Relational read snapshot reentrancy

Source implementation and generic regressions added for nested same-admission
reads without a second transaction. Preserve read-only behavior, context/database
isolation and cleanup; run both in-process and real-PostgreSQL regressions before
acceptance. Package adoption and downstream revalidation remain open until their
exact artifacts and results are recorded. Contract:
[admitted snapshot reentrancy](docs/relational-snapshot-reentrancy.md).

Local schedule-control wiring: compiled stream processors with declared application schedule
bindings receive the exact local control endpoint and depend on that process. Missing
control artifacts fail plan validation; unrelated workers receive no schedule endpoint.
Owner-local plan regressions cover declaration order and missing control. Integrated
schedule mutation and single-owner recovery remain unqualified.

Local EventLog projection: selected managed NATS endpoint bindings override cluster
runtime projections for provider kind, servers, stream and subject prefix. This
prevents escaped cluster JSON from reaching local workers; unrelated provider
settings remain intact. Planner regression checks valid JSON and exact endpoint
ownership. Actual worker startup/event round trips remain integrated qualification.

Local supervisor recovery retains its five-attempt budget across immediate post-
readiness crashes, with exponential backoff. A runtime must remain healthy for
60 seconds before automatic recovery receives a fresh budget; explicit reload
and changed-plan reconciliation reset the affected resource budget. Exit time
is captured before queued recovery work so queue delays cannot imply health.

Managed local scheduling: the supervisor supplies the canonical schedule-control
endpoint to its web host. Vite serve omits embedded schedule execution when that
endpoint is present, preventing a second lease owner; standalone Vite retains
its local scheduler and production web builds remain free of schedule execution.
Actual controlled-schedule mutation/restart qualification remains open.

Native GET host routing forwards the original request/path/input to its existing
query gateway using the declared runtime endpoint. TanStack Start uses Nitro
middleware restricted to the generated exact read-path set; unrelated application
paths continue normally. Reserved identity/health paths cannot be read aliases.
Actual packaged service/browser and identity qualification remain open.

HTTP runtime operations expose the native React mutation hook. Its idempotencyKey
option is evaluated per input and sent as the exact request header, overriding
configured defaults without sharing state between calls. Explicit invalid keys
fail before dispatch. Command-only revision/command-ID options are rejected for
runtime hooks. Acknowledgement and transport failure both leave durableResult
unknown; only application-specific retained observation can qualify completion.
Client regressions and a rendered-hook loopback test cover identity/retry routing;
full browser lifecycle and separately deployed workflow recovery remain open.

Code-agent run/cancel declarations preserve the runtime mutation-hook interface.
The controlled workspace regression checks both hooks and the existing fenced run.

Ory issuer validation now accepts HTTP only on localhost,127.0.0.1 or IPv6
loopback and otherwise requires HTTPS. Credentials, query and fragment in issuer
identities are rejected. The local provider qualification script reuses the
maintained browser-login helper and adapter, creates two real password sessions,
and checks anonymous/forged denial, restart retention and selective revocation
using an owned digest-pinned Kratos container and volume with cleanup.

Kratos application-role admission uses administrative metadata_public only.
Self-service identity traits never grant roles, even when named role or roles.
Existing deployments storing authorization in traits must move it to controlled
metadata or canonical application grants before privileged access is restored.

Local managed NATS lifecycle creates its declared file-backed JetStream stream
before publishing provider readiness. Existing streams must match subject, storage,
retention and replica semantics; incompatible state is rejected without mutation.
Official NATS clients are reused; application publishers remain verify-only.
Planner endpoint-ownership and supervisor startup-gating regressions accompany an
opt-in real NATS lifecycle fixture (packages/cli/test/fixtures/local-jetstream-qualification.ts).

Local workflow provider projection correction (2026-09-06): the local compiler
replaces target-specific Hatchet API/engine/TLS/token projections with the exact
allocated loopback endpoints and brokered worker credential. Unrelated provider
settings remain intact. The 31-case local planner suite and filtered deployment
compiler typecheck pass. Actual downstream startup exposed this defect; the
repaired cohort still requires packaged service/recovery qualification.

Local durable event-consumer lifecycle (2026-09-06): compiler artifacts now carry
exact EventLog owner, durable name, contract filter suffixes and acknowledgement/
retry policy for command processors and lakehouse publishers. Local planning
resolves processor capacity from the selected graph and provider prefix from its
local binding. Provider startup verifies retained pull consumers, creates missing
ones through official NATS clients, and fails on incompatible policies without
resetting acknowledgements. Runtime publishers/consumers do not provision broker
infrastructure. The owned real NATS fixture verifies acknowledgement retention
across restart and no redelivery of acknowledged messages. Compiler/reader/planner
regressions protect the declaration handoff; full packaged application acceptance
remains separate and open. External broker lifecycle is not qualified by this test.

Workflow native-edit context normalization now fills missing relational change
scopes from admitted values and the configured worker context secret, while
preserving carried scopes/digests and avoiding scope minting without a principal.
The generated-worker regression protects the inherited-context handoff. Retained
failed-operation recovery and installed downstream command qualification remain
open; source regression alone does not close them.

HTTP factory callbacks now snapshot referenced JSON-valued enclosing parameters
inside their own lexical scope while preserving module-helper dependencies and
same-named module bindings. Unused parameters are not serialized. HTTP policy
callbacks reject unresolved dependencies during compilation. Generic factory,
shadowing and emitted-authorizer regressions protect this boundary; actual
deployed lifecycle/authority qualification remains separate. See
docs/http-factory-callbacks.md.

- Callback dependency emission retains immutable installer-local sibling helpers
  and statically selected immutable factory members while rejecting dynamic,
  ambiguous, mutable, and unresolved captures. Full Billing lifecycle emission and
  domain-neutral execution regressions cover the source-to-worker handoff. Packed
  specialized results retain `Object.freeze`, and AST-based guards reject bare,
  aliased and nested `this` without treating comments or strings as captures.
  downstream application, native database, provider, browser, and deployed
  qualification remain open.

- Provider-binding convergence: profile-only AI semantic references and emitted selected configuration are covered; canonical local orchestration, runtime inference, retained migration and downstream qualification remain open.

- Concrete local execution: internal PostgreSQL resource composition reuses native
  Alchemy Docker container/volume resources. Native apply/state privacy, provider
  bootstrap, canonical backend wiring and retained migration remain open; no public
  local database constructor is advertised yet.

- Native local PostgreSQL now uses private credential-file references so persisted
  Alchemy props contain no resolved secret. Actual create/reapply retains identity
  and a row; restart exposes pinned Alchemy Docker observed-state diff debt. Repair
  that source and requalify the original isolated fixture before backend adoption.

- Conditional shared relational invalidation is implemented and covered in source,
  including metadata propagation, privacy-preserving shared records, lock ordering,
  authoritative preimage capture, and a real PostgreSQL public/private transition.
  Package the reviewed source,
  consume its exact artifact in the original downstream consumer, and rerun the two-principal directory journey
  plus retained restart before closing downstream qualification.

- C065 (v0.9): explicit anonymous public query snapshots implemented in an isolated source candidate, including an exact live-generated/catalog revision and digest fence, authored-to-emitted relational gateway evidence, and mixed relational/actor gateway isolation; independent re-review, maintained integration, exact artifact consumption and signed-out product qualification pending. Keep public commands/workflows, anonymous subscriptions and providers without qualified optional authentication outside this tranche. Verify anonymous snapshot-only metadata through exact packaged gateway, hydrated browser client and signed-out product navigation.
- C1251 (v0.9): target-free local Agentic Start now accepts an explicit typed
  local WorkflowEngine binding and authors its trusted local credential branch;
  Starter/developer/dedicated/external compatibility remains unchanged and
  fail-closed token/Secret provenance regressions protect the boundary. Fresh
  exact product generation and physical local workflow delivery/restart/
  teardown qualification remain open.
- C1283 (v0.9): target-free WorkflowEngine credential validation now carries and
  checks the exact selected application assembly binding and configuration digest;
  inactive installation-branch coincidence, stale/missing authority, and sibling
  consumer drift remain fail-closed. Exact package/product and provider-owned
  lifecycle qualification remain open.
- C1311 (v0.9): selected assembly authority now remains tagged as assembly when
  propagated to workflow descendants, and every workflow credential consumer
  requires current-generation selected binding/profile/alias provenance. Local
  scheduler projections reject independent credential drift instead of emitting
  a conflicting Secret/key. Missing or foreign aliases, wrong Secrets, stale or
  inactive credentials, and missing local WorkflowEngine providers remain
  fail-closed; exact package/product and provider-owned lifecycle qualification
  remain open.
- C1354 (v0.9): the target-free local profile now applies its source-map policy
  across all generated application runtimes, removing optional diagnostic maps
  and stale manifest references before retained-output accounting. Normal and
  unrelated profiles retain maps. The retained-output budget and provider-owned
  lifecycle qualification remain independent gates.
- C1393 (v0.9): public local PostgreSQL test-session grants now require
  issuer-authenticated current-session identity, immutable connection fields,
  restricted credential/lease/role authority, and fail-closed lifecycle checks;
  domain-neutral grant regressions and physical provider qualification remain
  separate gates.

- Managed event-dispatch gate 1 (v0.9): committed-event processors can now
  revalidate one retained destination relationship under an exact inferred
  service grant and mint an opaque process-local destination scope for signed
  workflow dispatch. The owner trusted context, receiver service identity,
  causal publisher and replay identity remain separate; payloads, copied
  metadata, foreign tokens and child options cannot replace authority. Existing
  required-context transactions, forced RLS and retained-policy migration remain
  the only database enforcement path. Destination admission is recorded as an
  inferred graph capability from Acorn syntax trees of the serialized callback
  plus its executable helper closure, while the compiler independently parses
  every serialized handler before its optional dependency bundle. Dot/bracket
  assignment aliases, multi-property/default/assignment-pattern destructuring
  and local imported helpers cannot bypass workflow/query/service-grant checks
  or lose the generated runtime method. Independent source review, maintained
  integration, exact cohort consumption and the original two-workspace
  separate-service restart/cleanup journey remain open.

- C1727 (v0.9): generic decision invocation custody now reserves one
  caller-stable logical invocation through an injected atomic store, validates
  complete finite candidate-plus-none distributions against the exact model
  artifact, and retains success or typed failure. The in-memory store is test
  only; a selected concrete provider, retained store, exact package consumer,
  model qualification and physical E2 journey remain open.

- E0 fresh Starter qualification: Kubernetes discovery now treats a 404 for an
  unserved desired custom-resource API as zero incumbents while preserving other
  fail-closed errors. The retained `ApplicationHost.managed` identity declares its
  actual compiler-owned physical contributor; the generated Agentic Start package
  pins the matching Effect platform shared prerelease. A disposable fresh Kind
  plan reached zero diagnostics. Exact packed-consumer replay and the separate
  v0.7.1 retained-state migration remain open.

- E0 concrete registry binding: `ContainerRegistry.local()` and `.oci(...)`
  now carry typed inspectable profile implementation metadata. Downstream
  products must bind their selected registry explicitly, prove operator-host
  publish and node pull reachability, and preserve retained image identities.
  Missing-registry resolution now fails closed before Kubernetes deployment
  effects. Exact downstream artifact consumption and physical publish/node-pull
  qualification remain open for the selected registry binding.
  `.local()` uses the OrbStack shared image store and retains node compatibility
  validation; `.orbstack()` remains compatible for existing profiles. The
  `ContainerRegistry.harbor(...)` Kubernetes path still needs a physical
  publish/pull and retained-identity receipt before AWS-hosted Kubernetes use.

- Celld review corrections: inventory the explicit external-operator contract at experimental maturity; reuse the CLI kubeconfig transport for bounded/cancelable observation; preserve configured private-cluster provenance. Retire the restored internal provider-runtime alias only in new packages with documented exact-cohort migration; old archives/installations remain pinned. Physical authenticated observation, retained Celld handoff and consumer migration qualification remain open.

- External Ory connection lowering now preserves selected issuer/public/admin
  string sources for Kubernetes workloads. Original application compilation and
  authenticated browser/provider qualification remain separate acceptance work.

- [v0.9] Promote the Agentic native Local scheduler into its selected assembly
  and lower its exact owned Hatchet dependency through the existing API Root.
  Neutral profile/workload/public-source controls precede the original admission,
  first service startup, real ordered migrations and restart acceptance.

- Native PostgreSQL cohort: name the explicit immutable repository requirement
  and supported official image spelling; preserve exact alias and retained identity.
  Internal protected-source custody groundwork remains separate from public integration.

- Fixed1Gi retained bind targets survive exact detach and failed remount rollback;
  explicit detach retries re-prove currentness/custody. Whole-API clean retirement
  receipts and stopped-root reconstitution remain required for restart adoption.

- Fresh native port conflicts report selected coordinates and member category;
  keep logical readiness separate from actual placed host listeners.

- Bound and sanitize native image/port diagnostic member identifiers; preserve
  fail-closed first-conflict ordering and existing source/physical identity checks.

- Join original child close and final fence on natural/group-already-gone process
  retirement before whole-Root clean-retirement attestation; durable restart
  receipts and retained reconstitution remain separate work.

- Preserve safe restricted-SQL readiness phase/check/actual-SQLSTATE diagnostics
  without loosening runtime role policy. Join initial API-owned native-prefix
  destruction under the original claim on startup failure; retain unknown
  outcomes and declared retained data. Original PostgreSQL failure diagnosis,
  live cleanup qualification and retirement of already-closed older prefixes
  remain open. An actual child-process close-latch regression now qualifies
  natural-exit joining; it does not grant whole-Root restart adoption.

- Native Local original failed-prefix retirement: configured zero-argument API
  action, same explicitly released-epoch claim, historical daemon commitment,
  exact original created Alchemy pair and full-ID disposal. Retain volumes and
  original unknown history; reject uncertain/extra rows and data-destroy policy.
  Source/provider/controller regressions precede original physical qualification.
  Multi-database partial materialization, crashed-owner retirement, complete
  clean-retired 1Gi reconstitution and post-update historical snapshots remain open.
- Correct 0656 cleanup grant to fresh-created records/empty previous Alchemy state
  and exact created container IDs; retained readiness failure never destroys
  earlier resources. Child-close joining is honest about inherited pipe delays.

- Close the remaining c037 fresh-cleanup evidence gap with full native-executor
  and Alchemy/SQLite regressions plus inventory/capture/pinning/targeting causal
  reversions. This is inert-driver evidence; original physical qualification and
  retained/fresh re-admission are separate.

- Native artifact budgeting uses an explicit captured operator policy. Preserve
  the compatibility 2 GiB maximum/700 MiB request default, permit host-granted
  finite ceilings for other application sizes, and keep the measured inventory
  refusal independent of application semantics, service quotas and disk custody.
  Consumer-agnosticism audit joins pre-handoff checks; no product-derived limit.

- [v0.9] Generic workflow gateway schema maps use complete offline digest-pinned
  compression; neutral decode/validation/filtering controls cover both maps.
  Original application compile-size improvement remains a downstream measurement.
- [v0.9] Document and pin the maintained `.identified(...)` fresh managed-domain
  seam and provider-specific collision diagnostics; original application startup
  and clean stopped-root recovery remain separate acceptance obligations.

- [v0.9] Preserve public private-constructor provenance across discovery and
  emitted runtime bundling for reusable workspace/maintained packages. Neutral
  separate-package minified re-registration and emitted-constructor execution
  pin the parity boundary. Installed packages that declare `@applik8s/applik8s`
  or `@applik8s/core` as a runtime dependency carry callbacks like the
  application's own (handlers, provider constructors, helper closures).

- Search backend bootstrap: serialize shared PostgreSQL schema/table/index DDL
  across independent logical-index runtimes with a schema-scoped transaction
  advisory lock. Keep per-index mutation locks separate; original application
  startup/recovery remains the acceptance gate after exact cohort intake.

- Shared schedule startupDDL: state bootstrap runs in one transaction; native
  and AWS occurrence bootstrap share one fixed-table lock. Other specialized
  runtime startupDDL remains open; this hardening does not identify the original
  sixteen child failures or establish application Ready.

- Native Node startup diagnostics: qualified `.mjs` main modules preload an
  observer that sends bounded encoded frames. Decode complete frames before
  existing secret redaction; discard malformed/partial encoded data. Preserve
  main/argv/environment/default fatal handling. Original error attribution and
  application readiness still require the next actual public replay.


- S1 restart recovery: source-owned completed-clean-stop custody precursor in progress.
  Bind ever-Ready CAS, native/Alchemy/fixed references and joined physical teardown
  under the original epoch. Next: explicit released-epoch restart admission and
  retained-volume/container recreation; crash/lost-lease adoption remains refused.


### Pending startup dependency observations (unreleased)

Generated HTTP and agent health bodies name the current initialization dependency;
query gateways retain all concurrent pending dependency families, including
multiple waits on one family. The operation authority exposes a passive
`preparationPhase` getter for schema verification, catalog staging/activation,
predecessor/static authority and operational observations. It neither issues SQL
nor grants readiness. The parent recognizes `initializationError` and
`lastDependencyError` through the existing bounded private redaction route;
public failure metadata contains only fixed dependency families and phases.

Listeners, initialization order/concurrency, retries and readiness deadlines are
unchanged. An absent HTTP response still cannot distinguish module loading,
pre-listener private hydration or a blocked event loop. Catalog-stage observations
are not proof of a PostgreSQL lock wait; same-connection backend observations and
original application startup/restart evidence remain open.


### Pre-listener startup observations (unreleased)

Verified Node .mjs launches can report a closed set of source-owned phase names:
main module entered (after static imports), initial credential/configuration
reads, private constructor waits, search runtime construction, and the actual
server listening event. The existing per-launch correlated decoder consumes
phase packets on stdout separately from fatal stderr frames. No values, provider
names, paths, SQL, tokens or configuration are in a phase packet. Unknown
arguments are ignored; observer errors preserve return/rejection identity.

Startup failures retain parent-observed child-spawn, first stdout/stderr byte
and first primary HTTP response timestamps, plus the last phase and its age.
The separately named reportedListenerAtUnixMs is a child observation: it cannot
prove an open port or grant readiness. An actual primary HTTP response is tracked
separately. The internal hook/token is not a security boundary. No module-entered
packet leaves static import/evaluation and earlier preload execution unresolved.
Only initial hydration assembly calls are wrapped; rotation watchers do not
replace startup observations. Runtime flags, environment, source integrity,
readiness/fences, initialization ordering, retry and deadline policies stay intact.
No PostgreSQL wait/backend, original Ready or restart admission is claimed.

Startup diagnostics: silent-child fallback phases and explicit enforced
start/deadline/elapsed fields complete the pre-listener observation slice.
Deterministic source/VM checks cover silence, output-only startup, reported
constructor wait and first-cycle health state. Full-suite/packed qualification
is queued behind the current original-application heavy campaign. Deadline
scaling and startup staggering remain unproven proposals, not implemented fixes.

Startup diagnostics: retained HTTP status/check pairing and latest-attempt
identity complete the remaining 401 attribution gap. Neutral source probes pass
and fail on reversion. Batch with deadline completion and pre-listener follow-ups
for full qualification/repack when the original replay releases the heavy host.

Startup phase coverage is extended across all maintained generated runtime
families and host/server entrypoints. Twelve child phases, all public failure
fields and private descriptor names now have a machine-readable diagnostic
contract; cross-emitter/preload/decoder and field drift checks cover it. Empty
phase logs are suppressed and PG binding assembly is labelled precisely. Last
phase/first-byte timestamps remain observations, never readiness or cause proof.

Catalog-stage diagnosis: passive source-owned wait-point observations now
separate connection acquisition, advisory lock, existing/list reads, write and
commit. Distinct pool/transaction PGlite controls validate six held awaits,
no stage pool escape/relock, and observer-failure isolation. No SQL queries,
backend ID grant, pool/deadline policy or shared-staging authority added. Actual
PostgreSQL session/wait counts and the original cause still need qualification;
static pool maxima are not usage. The remaining server-bundle entry/listener
marker and computed-deadline/primary-kind evidence wording are corrected here.

Native SignalStore follow-up: compiler-authored declared connection metadata scopes the reserved alias to signal-using workflows. Signal-free multi-database workflows/hosts retain admission; other streams no longer drive selection. Missing or conflicting declared authority still refuses. No grant, ambient URI or stopped-root recovery path is added. The neutral two-database and metadata-transport controls are prepared; qualification is queued behind the original replay heavy-host claim.

Native Local unresolved AI/StructuredGeneration workflow selector wrappers now refuse before runtime source emission with LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED. This applies only to reached capability contracts; concrete selected configurations and non-Local selection generation remain unchanged. No selector/key/endpoint value is projected by inference. Neutral source-boundary assertions are prepared; heavyweight qualification is pending.

Workflow bundling successor prepares at most two same-generation workers per fresh nonsplitting esbuild program, preserving standalone hashes, per-entry full input metadata and provider ownership order. This bounds batching without reusing authority proofs across generations. Collision/mixed-generation/shared-output cases refuse. Real framework qualification, memory and original compile savings remain pending; the tiny metadata probe passed.

Native workflow actor calls use the existing canonical endpoint contract for their validated ApplicationHost receiver. Endpoint metadata is emitted per reached actor effect; absent native host production still refuses, with no fixed-alias URL fallback. Non-Local endpoint projection remains unchanged. Source preparation only; real graph, authority and cycle qualification remain queued.

- [v0.9] Qualify and release native private SecretRef source binding: public nominal host capture, exact selected runtime/ref/alias, per-workload hydration footprint, protected read/redaction, scalar/default and primary database coexistence; neutral regressions and revert controls. Actual consumer token/grants and original startup/recovery remain delivery gates.

- Managed-domain custody controls cover symlinked and non-0700 private roots before discovery/allocation. Relocated roots are new domains; no restored-data adoption is granted.

Same-lifetime recovery is implemented through the native one-second-after-completion monitor and complete admitted-root reconciliation, with no exponential backoff or whole-recovery wall-clock guarantee. Public status is last committed state; it reports blocked/updating without endpoints during reconciliation, then Ready only after a fresh successful CAS. Test-only extensions qualify that transition and terminal unknown-error behavior using real children. Original captured web recovery remains open; see the supervisor RFP recovery contract.

The claim keeper explicitly exits its own Worker thread after pending renewal joins, SQLite closes and its stop reply is sent. This fixes Bun closed-parentPort workers remaining alive; the parent still requires acknowledgement and exit 0 and joins termination before releasing the claim. Real Node and Bun shutdown cases retain the current claim until the original parent releases it. No TTL or custody policy changes.

Native Local function-native schedule callers now declare the actual schedule-control receiver using the existing canonical endpoint slot. The caller appends the framework management path; the Root projects the issued loopback origin and shared internal-operation authority. Missing receivers refuse before process declaration. Kubernetes/AWS retain their existing declared management URL; no ambient fallback is added.

A portable required-native-environment manifest pairs selected emitted readers with their registered slot names. The bundle reader validates it; native workload issuance refuses an undelivered registered name with workload and variable before start. Initial registration covers schedule-caller endpoint and internal authority. Coverage is explicitly compiler-registered readers: this is not complete coverage of other emitters, dynamic SDK reads, callbacks or captured web bytes. The full required-slot sweep remains open; producers must register at the owning reader after target/contract branch selection, including conditional fallback semantics.

Native recovery consumer diagnostics successor: name consumer info/add/update/delete or before/after currentness frontier, retain exact cause and no uncertain-effect retries; manager-session remains aggregate. Original replay is the cause gate. Initial-start custody ledger (91 tests/two controls) is parked outside the worktree pending separate reviewed integration; no full failed-root retirement or stopped-root adoption grant. Full required-reader sweep and registry-driven manifest attachment remain open.

Native emitted-entry gate now covers digest-verified literal imports and free CommonJS globals before native process issuance, with canonical host-installed DuckDB external entries. Portable native closure copying, transitive addon/shared-library inventory and ABI preflight remain open; no runtime publication or original consumer Ready is inferred. Full registered-env sweep remains separate.

Selected Local query DB/cursor/context readers now join the registered manifest. Signal/workflow gateway/Saga/actor and SDK/captured-web coverage remain separate. Missing DB membership refuses before the manifest gate; no default alias is inferred.

Workflow SignalStore required-reader registration now follows selected signal effects through the artifact/bundle. The existing exact native alias is unchanged. Full workflow reader coverage and failed-root consuming authority remain open.

Local query-receiver reader sweep: selected HTTP/task admission readers and internal-placement admission secret now register with the owning emitter's existing native manifest. Genuine public-profile HTTP and typed task-query fixtures qualify registration and a Kubernetes no-native-manifest control; full private-provider, actor, profile-variant Search and projection reader coverage remains open.

Failed-initial re-admission source successor: one PostgreSQL domain with new
original-producer credential custody, exact retained volume, separate successor
history and the shared API/Alchemy lifetime. Real-root inert-driver sequence
qualifies restart/Ready/child recovery/update/joined stop; original multi-provider
applications, live SQL/content continuity, migrated roots and missing historical
custody remain unqualified/refused. Batch with accepted Fetch/confirmation/readers
and run exact-head tests plus two-pass artifact qualification before release.

- S1 source UPDATE: bounded same-lifetime HTTP comparison and unchanged completed
  migration preservation implemented with neutral issuer/source and real
  Alchemy/Node process tests. Original-service UPDATE is still required for stage
  6; generated private-file/credential layouts, other workload kinds and
  source-location-only catalog churn remain unqualified. Then continue the
  original-producer-based multi-provider failed-root design (PG + JetStream
  first); do not backfill authority into historical roots.

- Captured Local web native imports: derive canonical DuckDB anchors through
  declared supplier owners, preserve producer bytes, validate the server JS set
  before issuance and on cache replay. Native ABI/computed imports and original
  authenticated replay remain consumer qualification; captured-host UPDATE
  isolation is still open. Batch with same-lifetime source UPDATE before the
  PG + JetStream continuation work.

- Same-lifetime recovery: closed terminal step/resource diagnostics cover root checks and stream/manager requests; original data-present recovery is still unqualified. Heavy scheduling guard release does not clear quarantined deployment custody.

- Recovery labels apply only to instrumented leaves and failures escaping recovering reconciliation/checkReady. Outside replacement-Ready waits remain unlabelled; capture the live backend check. Exception-object labels retain their first registration, including inherited operation labels on a reused close error.

- Captured native preflight: default Node import conditions and legacy main
  resolution are qualified by neutral resolver-only dual-package fixtures;
  preserve named refusal and require original matched-host replay.

- Native participant paging: qualify opaque active-transaction keyset pages,
  managed visibility, rollback and generated model handles; retain find101 and
  application-owned quotas. Deterministic query/page refusals must fail result
  waits promptly without widening arbitrary error classification. Original
  consumer snapshot/cleanup and cooperating writer lock evidence remain gates.

- Local recovery diagnostics: source successor uses bounded process-table PGID
  filtering and adds a real leaderless-group case. Qualification queued behind the
  shared heavy-host claim; actual EPERM/root recovery remain open.

- Native compiler reproof: closed parent/child comparison codes and neutral
  unchanged/mutated imported-source controls; exact-child and frozen pack
  qualification pending. Original unnamed refusal remains open; no authored
  source change or consumer correction established.

- Workflow scratch provenance: reuse ordinary callback durable-location rule;
  neutral exact-byte modules reproduce location-only graph drift. Canonical
  post-build module/child reproof and original adoption remain pending.

- Reproof review follow-up: actual scope and pre-lowering parent-path coverage,
  legacy server durable-location bypass repair, and generated diagnostic reference.
  Canonical child/build/post-build/pack gates remain distinct from small probes.

- Standalone callable query classification: forward existing query-only public
  anonymous authoring and keep replay authority current. Neutral graph/policy
  and emitted-admission controls pass; packed original intake pending.

- Child graph reproof: bounded value-free member/path classes preserve the exact
  graph gate. Recursive ArkType allocation-ID drift reproduced at SDK and real
  graph levels; repair stabilizes generated local references. Neutral built
  Worker/child context comparison passes. Historical original input pair/envelope
  still needed; no original refusal resolution or lifecycle acceptance claim.

- Native JSON-column delegated emitter: retain the real original structural node
  registry alongside narrowed predicate references. Neutral select/insert/update
  and nested native model graph regressions cover generated-reference identity;
  original admission qualification remains required. No graph guard bypass or
  runtime JSON predicate relaxation.

Unused definitions that are proven by the actual ArkType registry and reference
only already-canonical local targets are retained and named by structural order.
This supersedes blanket preservation of their generated names in the earlier
recursive-schema note. Definition bodies, annotation literals and reference
targets remain; authored names and unknown definitions retain their names. Generated definitions
with unresolved local generated targets retain their names; ordinary reference
rewriting still preserves targets when another definition is renamed. This bounded extension also stabilizes original
root definitions retained inside native model operation schema envelopes.

- Local custody: prior cohort already contains exact-PGID `ps -ax`. Add closed
  original PID/table correlation and a maximum shared one-second initial EPERM
  probe grace, preserving kernel/close/currentness proofs and post-signal waits.
  Real macOS zombie/reap primitive qualified; original zero-row EPERM cause and
  recovery/teardown remain open. Batch with the native JSON schema correction.

- M2 native query slice: opt-in immutable HTTP placement and issuer lifetime pins
  are wired behind the conservative launch proof. Pending qualification: real
  emitted query eligibility, same-controller changed response/unchanged sibling
  PID, then the original query service. Compilation-cache integration and broader
  workflow/stream families remain separate; no update speedup is claimed yet.

M2 query native placement remains OPEN: the real emitted query producer refuses
NEUTRAL_REAL_QUERY_NATIVE_REUSE_UNSUPPORTED under the current location-independent
closure proof. The promise is in m2-query-gateway-producer.character.test.ts;
handwritten placement regressions do not qualify query/original PID reuse. A
generic emitter or complete output-closure contract is needed; do not widen the
existing proof by deleting its filesystem/import guards.

- Local passive provider readiness: shared confirmation now distinguishes timely negatives from timeout/late/unobserved uncertainty; live signed-HEAD/controller qualification is required before release. Parent CPU starvation and per-node recovery remain open.

- S1 bounded close: recovery-attempt execution deadline, synchronous close cancellation, original-epoch resume reproof and separate retirement fences implemented in source. Source gates only; live/build/intake remain. Noncooperative IO/finalizer settlement, explicit-update deadline and full failed-root custody remain open; no universal terminal-close bound.


- [M2 source preparation] Add passive bounded generation capacity counters to
  parent admission/update diagnostics, including clean-fallback refusal reasons.
  No policy enablement. Next: review/native sink gate, original-path query
  footprint/selection and same-controller changed-response/unchanged-PID proof;
  per-root joined pin release remains deferred.

- M2 per-root pin retirement integration is designed, not implemented: transfer
  selected-generation references before retiring the predecessor only after joined
  apply/Ready/currentness; preserve both on uncertainty. Source/cache objects do
  not supply join authority. Lifetime generation/byte limits remain intentional.

- QWO Local sender preparation: exact shared query/catalog/root/handler/engine/
  worker resolution and generated callback/import/execute composition exist.
  Source initializer/authority/envelope tests use controlled GET transport.
  Both early refusals remain until full emitted/native credential projection,
  receiver negatives, deadline and retirement gates qualify the approved
  one-shot GET-only feature. No feature or journey completion claimed.

- Iteration cost: attribute child time outside esbuild via fixed emitter/retained-packing/storage phases; measure one controlled same-controller admission/body-edit update before assigning multiplier cause. Existing artifact byte-cache primitives have no production caller; post-emission output placement is not compiler reuse. Next: current closure-aware preflight reuse, then real producer cache wiring and warm selective apply. No performance or unchanged-PID qualification from numeric observations.

- M2 query tracer: native-origin fixed query bootstrap source is present; first live selection review, issuer execution/materialization, warm refresh/apply and measured readback/PIDs remain open.

- M2 query tracer: exact-Ready issuer start/request ownership and writer-only cancellation are wired in source. Next: explicit default-off warm refresh with real selection/materialization projection into existing apply, then neutral served body-edit/sibling-incarnation/cold-baseline proof. Workflow drain/version remains sequenced after that first served number.

- M2 query tracer: nominal warm selection/materialization and joined post-Ready byte commit are implemented in the private issuer. Explicit DEV priming/refresh selection and the neutral served-change/unchanged-sibling-incarnation gate remain the critical path; no M2 capability or latency qualification is implied.

- M2 first served query tracer: private controller priming/refresh is now connected in source to actual authority selection validation and existing serialized apply/Ready. Next gate: exact build and selection safety review, real fixed-child lifecycle, public changed-response + unchanged sibling incarnation + cold baseline + joined close. CLI selection/UI HMR and workflow continuation remain separately unqualified.

- M2 first served gate: authenticated neutral driver is prepared with source/build/claim binding, actual warm controller path, changed-response and sibling incarnation checks, a public cold-update baseline, and owning close. Needs focused selection/run review + exact build + live gate. Source-only frontier controls now match the real active Ready pending record. Parent timer/hung-host and early failed-activation custody limits remain explicit; no automatic release or fixture deletion.

- Recovery-policy fixture protocol hard guard added: explicit opt-in plus active injected canonical claim, including every authority fork; source-only refusal tests and default LIVE-filter skip proof. Other existing opt-in live suites retain their own guards; no repository-wide completeness claim.

- D25 Iceberg warehouse option (design only; after M2 gate): reuse qualified
  LakehouseDataset/LakehouseQuery and selected ObjectStorage/Ceph-RGW bindings;
  add a typed catalog dependency and maintained Iceberg/Parquet adapter, explicit
  read/write/maintenance grants, retained catalog lifecycle and bounded table
  maintenance through existing JobRuntime. Existing JSON lakehouse is not
  Iceberg. Catalog/writer selection and three-profile interoperability remain
  open. Owner Applik8s; next event is the post-M2 design checkpoint, not sprint
  implementation or a new host reservation.


- Local DEV warm-session follow-up: before the finite compiler session expires,
  offer an owner-bound quiescent re-prime/checkpoint decision before accepting
  another edit. Do not let a session writer's expiry manufacture Ready or widen
  byte/currentness authority. Qualify suspend/parent-death/RSS and long-session
  repeated edits; the private thirty-minute floor is not an unlimited daemon.

- M2 installed compiler-unit bootstrap: pure portable codec/publication source
  landed; archive-metadata reader/writer, fixed-location owner wiring and exact
  packed consumer proof remain open. No consumer private checkpoint workaround.

- M2 portable publisher/fixed own installed location source wiring prepared:
  require exact final types/source tests, archive/publication and installed-loader
  first-selection assessment, reproducible pack and real packed consumer proof.
  No runtime/default tier enable or M2-capable cohort claim until those pass.


M2 installed cold footprint eligibility: isolated current installed compiler unit opens/reproves/closes successfully, while the original cold-to-warm handoff still refused before public Ready. Keep this blocker open. Expose only closed footprint state/check/subphase/counters in existing compilation progress, then use a cold-only API admission to identify the actual unavailable reason before another full serving attempt. Unit presence/diagnostic DATA cannot supply warm execution authority; no cap or loader relaxation.


- M2 installed cold observer frontier after b3f00fb4: original cold-only admission/close passed; footprint unavailable at observer, one JavaScript target unobserved and source-unavailable/configuration-unclosed. Correct finite literal warm-entry/watchdog asset declarations and regress the maintained source through the real checkpoint classifier with an inert bundler. Keep unknown computed vendor URL refusal. Re-prove actual installed cold footprint before another full serving original; no source/component-to-customer credit.


- M2 root frontier after exact 9b cold-only: source-unavailable cleared, observer reached 4,662 records/1.856 MB metadata then refused root; source bundle under inherited cwd was outside selected entrypoint directory. Place default active-footprint discovery inside its already selected source root and reserve/ignore only unique compiler discovery directories in Local polling. Preserve fixed roots, parent source digest, full-byte/currentness and unknown-root refusal. Qualify source, exact pack and fresh cold eligibility before another full serving original.

M2: qualify the private artifact projection proof-corridor reduction with release, source supersession, byte drift, publication close and membership controls, then exact installed automatic-save measurements. Current neutral diagnostic series still misses 60s/30s; no consumer acceptance implied.

M2: qualify fixed native projection/lowering proof-scope fusion with real metadata-window, nominal-origin, source/byte drift, private-input and preflight controls; then exact installed three-save/cold/close measurement. ACE remains functional with52.224/66.563/60.610s: only1of3<=60 and none<=30.

M2: qualify the bounded joined discovery proof pair and retained-rebuild observations, then measure current installed save latency toward the30s aim. The prior neutral three-save lifetime met60s at52.975/53.331/45.516s; consumer/wholeCLI/UI/workflow acceptance remains separate.


M2: qualify bounded bootstrap wall-fence advisory forwarding and last-phase retention across cold/warm parents, preserving independent deadlines and actual joined retirement. The current neutral run served three edits under60s but failed the required structural cold fallback before import completed; diagnose that failure without inferring OOM or widening a guard. No whole-journey or customer credit from the warm subpasses.


M2: qualify overlap of the already-owned retained rebuild with the fresh
resolver pair, including mixed-failure joins, close during the entire batch,
unchanged currentness proofs and complete durable diagnostic vocabulary. The
latest neutral functional series met60s on one of three dependent saves and
missed30s throughout; consumer acceptance remains separate. The new scheduling
source has no measured serving improvement until a current original lifetime.


M2: retain the closed original cold compiler-unit opening check through the
footprint/result/durable observation codec, then identify the actual installed
cold-to-warm baseline refusal with a bounded current reproduction. A warm
manifest refusal does not uniquely identify the earlier cold unit failure.
Do not widen guards or reuse an isolated unit token. Original three-save/cold
fallback/close and consumer qualification remain separate.


M2 failed-close compiler custody: qualify distinct writer-only issuer retirement
after pending application operations join, including synchronous abort-listener
reentry, accepted late initializers and uncertain writer joins. Keep historical
application/candidate/output pins until clean application retirement. Require
actual original compiler/API joined close before claiming recovery or M2.


## Local process-host restart qualification

Source integration: same-owner, revision-fenced `restartApplicationHost`, serialized with update/recovery and joined on close. Remaining: complete source gates, independent source/first-selection assessment and exact packed installed process-host/sibling/data-continuity qualification. No provider restart or consumer acceptance claimed by source integration.


- Native preflight batch source integration (unqualified): reuse the existing
  checked bounded dispatcher at the fixed isolated API resource scope, retaining
  serial CLI and expired-session behavior. Qualify full ordinary affected source,
  then an exact real-Node component and original installed journey; do not count
  private test selection or source changes as a measured startup/warm gain.


Compatibility: the explicit private qualification retains its strict capacity
refusal. A normal API session may keep the original serial checker when the
bounded planner reaches its internally branded capacity before any child.
Capacity-unexamined inputs retain the old incremental validation and mutation
semantics; that branch earns no whole-set snapshot or validation proof. Any
refusal actually reached by planning or a dispatched member propagates with no
retry. Successful batch plans snapshot the complete set before dispatch. No
parser/process/transport cap, currentness check or owning join is relaxed.

Normal batch sizing also respects the existing ten-minute aggregate owner cap:
use at most floor(aggregateCap / perMemberTimeout) members, bounded by the
unchanged128-entry transport cap. If one member policy exceeds that aggregate
cap, keep its original single-member owner. Explicit strict qualification keeps
its original planner. No timeout or aggregate limit is increased; per-member
timeouts, queue/currentness and joined retirement remain owned by the existing
process code. Affected regression, type, lint and real-child qualification remain pending for this integration.

Nested ordinary native scopes each retire their own batch-selection session.
An active outer ordinary scope cannot keep a settled inner selection alive;
only the explicit strict qualification retains its intended enclosing lifetime.
Resolved and rejected inner callbacks are both covered by the authored controls;
those affected regressions remain pending actual execution.

- Native preflight adoption follow-through: real-entry suite now includes the normal API scope (three members, one group, no authored evaluation). Authored/unrun; retain the separate current-built physical gate, ordinary source gates and original installed journey before performance or adoption credit.

- Dependency-source startup diagnostics: qualify the closed module-intrinsics
  parse association (loader/transform/outcome/exact-text hashes) and six neutral
  controls, then associate the actual generated-runtime input before choosing a
  causal repair. Do not infer a transform failure from an Acorn import error,
  replace installed/generated files, or repeat a failed original blindly.


### Native protected transaction candidate — source integration in progress

The current source candidate joins the original SQL attempt, including nested
edits, through one private recording-clock frame. Participant point locks bind
the physical table and complete identity, including absence. A completed range
read records selected point identities but does not provide predicate/phantom
isolation. Complete participant writes stay registered through their final SQL
and ownership check. Unawaited accepted work prevents commit and is joined on
retirement; it does not become detached application work.

Pure query/page argument validation happens before provider dispatch. Invalid
arguments can be caught without poisoning the transaction; an accepted provider
or ownership failure remains sticky. PostgreSQL savepoints have matching private
checkpoints. Rolling back a clock first captured after a savepoint loses the
business lock/time frontier permanently in that attempt: only fixed kernel
rejection settlement remains possible. A new transaction retry starts fresh.
A clock captured before that savepoint remains bound to its earlier held locks.

Protected time is not yet supported for managed-lifecycle model graphs: those
paths refuse capture until their additional lifecycle decision locks are part
of the frontier. Existing unprotected managed operations retain their behavior.
`context.now` remains envelope time. Captured time is used by owning durable
metadata only after successful capture; a rolled-back capture is not reused.

Independent generated HTTP result lookup is limited to canonical-assigned
native write routes. A current canonical backing grant is mandatory; a public
classification, stale principal role, receipt DTO or digest is not authority.
Public/application-policy routes retain their original current-writer admission.
Reader receipts cannot authorize new writes. Writer policy and original input,
identity, catalog, target, context and persisted receipt checks remain separate.

Qualification update, 2026-10-23: the maintained
`native-public-fence-composite-postgres.vertical.test.ts` case passed on
PostgreSQL 17.10 with two real connections. It observed the held public-row lock
before an absent private composite frontier, one post-lock database recording
time, persisted receipt/metadata equality, restrictive principal/workspace RLS
under a non-superuser role, and replay after eligibility withdrawal without
handler or clock recapture. The isolated server completed a clean fast shutdown.

This is one neutral source-component case with a controlled principal and
injected runtime loader. Generated independent HTTP reader admission, savepoint
and managed-lifecycle coverage, original application/provider readiness, exact
consumer adoption and full CI remain separate. Neither the SQL result nor the
current local artifact grants runtime or release authority, and historical
neutral serving measurements are not relabelled to this source.

- [ ] Qualify selected HTTP/query TSX callback closure replay through current built
  artifacts and the original application lifetime. Owning source extends the
  existing independently verified, exact-input lookup table; source controls alone
  do not establish installed readiness, warm timing or consumer acceptance.

- [ ] Qualify the complete native HTTP original-result completion and ordinary
  role-only invocation correction through public authoring/discovery and the
  original lifetime. Source-issued completion/currentness and joined pending
  work preserve the owning kernel; emitted controlled fixtures are not deployed
  application or consumer acceptance.

- M2 HTTP dependency preservation: retain complete typed handler/policy syntax records through both declaration/server and graph projections; independent reproof, POST/webhook roundtrip and pure emitted-factory controls. Current source/control additions await qualification; no authority or consumer gate is granted.

Stream processor groups (unreleased source): a named `processor.group` runs its
handlers in one process on Local and Kubernetes, each handler in its own worker thread
with its own scoped environment, database connection, role and checkpoint. See
[the contract](docs/stream-processor-groups.md). Next: optional default sharing of
ungrouped handlers behind a switch.


- Local CLI protected-source intake: explicit profile-matched nonsecret manifest
  reuses the existing API nominal capture; source/regressions pending qualification,
  no credential/runtime/consumer execution or new authority selected.


- M2 compiler follow-through: qualify the private layout-to-checkpoint failure
  observation on current source and exact artifacts, then resolve the observed
  owning refusal before downstream qualification. This is an observability
  correction; it does not establish a file change, permission cause, repaired
  compiler startup, serving latency or completed original journey.


Gateway graph-reproof diagnostic follow-up (source only, qualification pending):
the bounded private classifier now recognizes the four typed gateway callback
families and the authentication/readiness profile callbacks. Source, dependency
resolution location and unresolved metadata use the existing closed classes;
unknown gateway fields and provider configuration remain opaque to that
classifier. Whole-graph equality remains the acceptance gate and the IPC
vocabulary/caps do not change. This is not a repair or unique-cause proof for
any prior graph mismatch, artifact/consumer qualification or latency result.


Maintained producer contract follow-up (source only, qualification pending):
publish-order validation rejects duplicate-plus-omission vectors before the
cohort producer runs. The existing cohort producer and its existing inert test
share one archive-name formatter, covering scoped and unscoped manifest names.
These are catalog/format invariants, not descriptor-pin, payload/provenance,
installer-result authentication or consumer admission proofs. Fixed cohort
count, checks, private handling and publication authority remain unchanged.


### Retained-generation inventory refusal diagnostics (unreleased source)

The existing parent-owned retention observation can include the last inventory
capacity limit (entries, bytes or depth), its observed amount and unchanged
maximum. The visitor records only finite path-free scalars from its own refusal;
the strict admission writer validates the same optional closed shape. Missing
details remain absent, and older count-only samples remain accepted. Joined
reads, currentness/error precedence, optional clean-cold fallback, baseline
origin checks and all inventory/retention caps are unchanged. This is source
diagnostic preparation, not an application startup repair or serving result.


### Explicit Local API-host generation capacity (unreleased source)

The maintained Local constructor can snapshot the existing finite retention
policy through localRuntimeGenerationRetentionHostPolicy. Defaults and all
origin/currentness/cap guards remain unchanged. Neutral controls cover the
cold inventory limit, the next full reservation under an insufficient aggregate,
and protected cold/warm pins plus pending recovery capacity. Test-only scopes,
application/HTTP/environment data and retained-output packing remain distinct.
This is source preparation, not an arbitrary blanket increase or evidence of
Ready, warm eligibility, consumer adoption, performance or recovery.

A successful clean-cold capacity fallback now has negative source provenance
only: required query warm startup returns the closed
LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED code before creating its compiler
owner. No warm origin or pin is synthesized; clones/diagnostic counters keep
the existing origin refusal. A real cold-lowering/inert-writer regression covers
that composition; native Ready and consumer qualification remain pending.

- M2 required root-query baseline: prepare earlier negative admission from the
  real compiler-owned allocation/completed-inventory result, preserving optional
  cold fallback, full positive native/Ready proofs and joined-owner custody.
  Exact source regression/type qualification, artifact adoption and original
  serving measurements remain pending; this does not complete M2.

- M2 composed retained-root binding: qualify exact producer-owned relowering
  correspondence for selected framework process/credential closure, with genuine
  completed-generation/pin controls and copied/changed-scope inverses. Original
  consumer adoption, Ready and measured warm behavior remain separate.


- M2 discovery scratch: qualify the original issuer's stable private generation
  reservation, exact cold/warm input/reader binding, bounded exclusive writer and
  memory-only reproof together. Preserve original source/byte/currentness/Ready
  checks and all retention ceilings; test capacity, copies/getters, pending close
  and full-write-then-sync/close failure. Built worker/packed adoption and original
  application serving measurements remain required; source integration is not M2
  completion or recovery qualification.

- Keep post-proof cancellation/deadline dispatch fences and one-use closed
  compiler failure delivery in the same discovery scratch qualification. Bind
  the actual SOURCE QA HOST observer to each new attempt, preserve immutable
  predecessor snapshots, and distinguish passing source checks from real
  compiler worker/adoption/serving qualification.

- Local generation currentness failures: preserve a closed path-free original reproof stage in existing parent progress and strict numeric sink, without changing byte proof, storage policy or retention/launch authority.


### M2 preflight dispatch attribution follow-through

- Implemented and regression-tested four bounded preflight dispatcher phases,
  including exact error propagation, delayed settlement, validation-getter short
  circuit, IPC roundtrip and durable parent/child observation storage.
- Remaining: adopt a separately qualified future artifact tuple when useful and
  measure the original application path. Invocation counts are not parser-child
  counts, an exclusive CPU profile, a currentness repair or an M2 target result.


### M2 rejected discovery evaluation follow-through

- Source work: preserve exact failed-Result provenance across the existing
  reproof refusal, strict child reply and owning parent Error; expose only fixed
  stage/native-kind/known-code observations and explicit code origin.
- Qualification: pure codec/provenance/branch controls and current filtered
  types/lint first; neutral loader/parent-child components remain explicit
  selection boundaries. Qualify and deliver a coherent artifact tuple only
  when ready; do not replay an unchanged original merely to guess a cause.
- Acceptance remains original application startup/Ready and representative
  warm edits. A failed evaluation phase or diagnostic Source change alone
  establishes neither a causal repair nor a target response-time result.

- [M2 source] Align the original retained discovery writer and exact census with existing callback scratch provenance; preserve all storage/currentness/retention bounds. New compiler artifact and original journey qualification remain separate; no unique historical cause established.


- M2 evaluation refusal: qualify the fixed callback-source parse code through the
  negative Result/reproof/reply/parent corridor, with unknown-code/getter/privacy
  controls. Prepared neutral ESM syntax/linkage/initializer cases remain a separate
  first-selection component until actually run; parser success and native Error
  class do not identify the original failing module. Exact artifact adoption and
  the original startup/Ready/warm result remain open.


- Qualify the generic exact-error application failure observation source, private-field/identity/reaggregation controls, package exports and normal artifact adoption. Preserve original startup failures and no-retry/private-record boundaries; no Ready or consumer result follows from observation.


- Qualify the closed route-transform label at the owning parser producer and
  paired compiler Result/wire/parent path. Preserve private-diagnostic opacity,
  fallback/parser/authority policies and original failures. Exact normal
  adoption and the original journey must establish any repair or Ready.


- Qualify paired discovery Worker/server observation identity preservation through
  exact artifact adoption and the original application boundary. Source regressions
  cover real codec/composition, request correlation and privacy; arbitrary nested
  aggregate traversal and a universal startup guarantee are deliberately excluded.
  Preserve prior failed/unavailable observations and normal publication/claim/custody
  boundaries; no Ready, repair or customer timing follows from Source tests.


- Qualify lazy package-owned authoring-tool resolution and the closed correlated
  esbuild fallback frontier through exact normal artifacts and the changed original
  application. Preserve old failures/private carriers and do not equate neutral
  resolution or mocked facade controls with a unique earlier cause or repair.
- Carry the existing current CLI credential-source and watcher path/drain Source
  corrections in the next necessary coherent normal-artifact delivery before
  separate automatic CLI qualification; the retained older CLI already has its
  explicit query-body/API watcher route. No duplicate watcher or standalone pack
  follows from this Source coverage note.


- Qualify the complete versioned authoring/review skill bundle as one Source
  slice: catalog entrypoint, package assets, guidance, surface-accounting map
  and existing discovery/drift regressions. Preserve its named Source baseline
  and exclusions; an installed catalog release label is not compatibility or
  runtime evidence. Reuse exact artifact qualification at the next necessary
  package delivery rather than adding a standalone pack or release gate.


- Qualify the defining-package authoring-tool origin through canonical discovery
  and host-composition bundling when issuer-owned output is outside application
  module ancestry. Preserve lazy loading, existing dependency/currentness/member
  proofs and private failure semantics. Neutral detached-origin/source-facade
  controls do not establish real installed bundling, application Ready or repair
  of a particular historical failure; deliver exact artifacts and rerun the
  original admitted path after the necessary qualification.


- Detached authoring-origin Source follow-through: the first current compiler-filtered type run refused TS2345 at the AST argument and transformed-file indexed accesses. Preserve that failed run; explicit presence guards now narrow both entries without casts or runtime authority changes. The corrected complete Source, tests/types/lint and later production-plugin/installed qualification remain separate until actually completed.

- [v0.9, Source candidate] Qualify private layout operation/counter observations
  and use the actual refusing operation before changing any read policy. Preserve
  exact nominal failure identity, ordered joined batches and original layout
  digest/currentness/eligibility guards. No historical cause or consumer repair
  is established by Source diagnostics alone.

- [Source] Preserving Starter identity composition forwards an optional typed verified-evidence projection through the existing selected authenticate/optional callbacks; reuse Ory/workspace/cancellation/kernel authority and four-operation provider composition. Real installed/operator adoption remains separate.


### Required-cold private diagnostic access

Retain the original parent failed-generation coordinate for explicit bounded owner-private error capture. Source regression must traverse the production parent failure path; consumer capture/adoption and actual operand read remain separate and unqualified until observed.


### Supported runtime-AI definition checkpoint closure

Include the declared runtime-AI public dependency in the fixed static discovery program, letting the maintained builder resolve and seal exact transitive modules. Preserve unknown/unqualified/native/asset refusals and all limits. Exact installed original admission and subsequent warm response remain pending.

### Closed cold-bootstrap failure diagnosis

Retain the exact supported inner check across checkpoint/bootstrap/unit wrapping and expose it through the existing refusal phase, preserving all deadlines, private handling and retirement. Unknown errors retain the original phase. Actual consumer startup and warm response remain pending; no historical cause is reconstructed.


### Checkpoint asset refusal site attribution

Narrow the existing asset refusal with fixed toolchain/URL-literal/input labels and production-branch plus cold/warm decoder controls. Use the next actual original application result to select the owning correction; preserve asset eligibility, all limits, original failures and private evidence. A closed site label is not successful startup or operand authority.


### [M2] Native file witness read consolidation

Native discovery Source observation uses one bounded descriptor SHA stream in
the existing witness session, retaining full currentness/EOF/realpath checks and
original native-loader fallthrough. Concurrent reads reserve existing count and
byte budgets before awaiting; pending snapshots cannot authorize reuse. No
compiler-unit coverage exemption, complete-closure flag, output reuse or serving
performance result is introduced. Actual native/consumer measurement remains open.


### [M2] Iterative production per-target parsed-input walk

The existing production standalone metafile extractor now walks deep parsed
import closures iteratively, retaining depth-first order, cycles, tree-shaken
dependencies and original membership/shared-chunk refusals. This changes no
compiler/planner/witness capacity or reuse authority. Existing private baseline
codec/store/lifecycle modules are reused; actual concrete driver/target witness
association and native/consumer feedback remain open.


### [M2] Stable target membership through emission settlement

The existing emission join captures its target-array membership before any
emitter starts. Bounded workers cannot pick up later caller replacements,
appends, deletions or truncation. Both routes refuse missing slots after joining
accepted work and preserve explicit undefined/falsy items, original result and
failure order and concurrency policy. Item objects are not copied or certified;
actual consumed-byte/currentness and private-baseline checks remain separate.
No new executor, registry, target selector or runtime/serving result is added.


### [M2] Unselected consumed target/file association

An internal, unselected adapter associates per-target parsed metafile inputs
with exact fresh file-witness DATA and joins the existing private snapshot
codec. Missing/virtual/ambiguous inputs, conflicting fragments and bounded work
refuse association. Joined snapshots remain closed:false with no caller
promotion option; actual configuration/plugin/resolution/unit/output proof and
concrete driver/emitter/CLI selection remain open. No store, registry, public
API, execution grant or serving-performance result is introduced.


### [M2] Exact owned parser-byte frame and baseline association

The unselected private input loader and target adapter share exact canonical
v2 parser-byte DATA with path/loader/returned-byte count and the existing
witness digest. This closes their virtual/file representation mismatch without
a pathname reread, legacy byte-count inference or new registry. Conflicting or
unknown frames refuse; joined snapshots remain closed:false. Neutral owned-file
and inert callback controls are not a Native/parser/service/serving result.
- Source: real workflow generation and the original target-build policy are separately awaitable through the same normal emitter; production private-driver current/consumed integration remains open. New authored-preparation controls await claimed qualification.
- Source continuation: ordinary workflow contract preparation now precedes filesystem awaits and is shared with the private driver seam; fresh discovery/current-input/actual-consumed integration remains open.


### [M2] Known workflow virtual-input consumption

The normal workflow preparation now declares its fixed virtual heartbeat input
before the SDK starts. Its actual callback records the original module bytes in
the existing witness session; the final input check requires a fresh callback
occurrence and exact declared/observed digest and SDK byte count. Private target
association retains virtual dependency edges and rejects ambiguous file/virtual
names. Publication receives the captured pre-build intent rather than rereading
mutable worker choices. The emitted heartbeat body is unchanged. No new store,
target selector or complete-closure flag is introduced; snapshots remain
closed:false and the concrete current/consumed driver and runtime feedback stay
open.


### [M2] Shared workflow byte-output delivery

The normal workflow compiler's internal output-delivery choice now supports
actual SDK-returned bytes through the SAME fixed build policy and fresh ordered
plugins. Ordinary file output remains the default. Bytes mode adds write:false,
retains generated paths and captures real output vectors before scope awaits.
Genuine preparation precedes this operation; private publication uses those bytes
without a temporary target-output file reread. Six neutral Source controls,
current noEmit types and scoped lint pass; target SDK results are inert in those
controls. This is not a concrete persistent driver, current-input proof, complete
closure, Native serving or performance result.

- 2026-11-05 witnessed workflow current-input boundary: revalidate original generated bytes before SDK compilation using the existing bounded descriptor verifier, then fence prepared identities; retain actual parser-consumed matching and cold-only partial snapshots. Concrete driver/full discovery remains open.

- 2026-11-05 [M2] Startup inventory attribution: split web capture, migrations and captured-module/native-import analysis in the closed numeric observation. Qualification and an actual original-application breakdown remain separate; no cache, byte/currentness guard or compiler budget is changed.


Compiler discovery witness follow-up (source candidate): existing-key checks at the exact shared witness cap preserve original change checks without consuming a new slot. Actual rereads retain cumulative byte charging and pending new-file slot reservations. The first failing resolver or retained-build witness now carries a closed, path-free limit and numeric observation through startup/refusal and the issued initialization diagnostic. Bounds, original refusal, full currentness, and retirement remain unchanged. Focused source qualification and real application feedback are pending; no Ready or performance result is claimed.

Required discovery reproof now rejects at callback boundaries once its unchanged witness capacity is exhausted, while joining accepted builds and original end fencing. Ordinary cold discovery has no explicit witness and retains its original path. This bounds wasted work after a known proof failure; it does not prove the cause or timing of a prior application failure.


Private server-retained continuation Source groundwork (unselected): closed bounded state/binding/limit records, random opaque pointers, original-record readback, post-commit expiry reproof, CAS revoke and joined close. No public export, crypto protocol, real durable/atomic-capacity adapter, current-read-rights factory, native route or runtime qualification. Neutral controls are authored but UNRUN while the current M2 application owns the shared execution window.

Continuation Source self-review successor also scopes lookup coordinates to expected principal DATA before storage lookup, freezes issue results before repository code observes them, and fences reentrant clocks after observation. These are private unselected mechanisms, not current-rights proof. All43 intended continuation controls remain UNRUN; current M2 artifact/run is unchanged.

The same private continuation successor binds an explicit owner-local pending-operation ceiling and nondecreasing observed clock floor. Neither replaces genuine store-global quotas, trusted restart time or current-rights ownership. All43 intended controls remain UNRUN; no runtime/factory/store selection.

The private continuation owner also refuses same-owner repository reentry before another outer transaction. All43 intended Source controls remain UNRUN; no runtime or SQL qualification.

Compiler discovery resolution representation candidate: intern exact query DATA into bounded participant frames while preserving plugin/registration identity, explicit marker contexts, original callback results and complete fresh-snapshot comparison. Shared 16,384 slots, native independent caps, currentness and cumulative read charges remain; the counted resolution unit changes from callback row to complete query frame with new 16-part/16-KiB/4-MiB closed bounds. Focused qualification:124/124 tests/seven files,23 selected type roots zero errors, lint zero errors/warnings. No Ready/performance result; original changed application feedback remains pending. See docs/compiler-discovery-resolution-witness-frames.md.

Private process-local retained-continuation repository Source candidate (unselected): actual serialized bounded instance/namespace/principal full-record counters, original-content CAS, expiry retirement, sticky logical rollback, captured-scope refusal and joined outer shutdown. Volatile one-process ownership only; no durable/global/current-rights/provider/route/public selection. Twenty new actual-component controls authored UNRUN; prior43+143 private cases remain UNRUN. Compiler/consumer qualification is separate.

- Compiler discovery metadata: losslessly factor repeated resolution text in
  independent session/native ledgers; include full dictionaries in canonical
  snapshot/currentness and byte-cache copy/comparison. Numeric 4-MiB ceilings,
  logical tuple/frame limits, mixed witness slots and read budgets remain;
  encoded-metadata admission is explicitly a changed counting unit. Neutral
  differential, economics, malformed-data, atomic refusal and cache controls
  passed 140/140 with 26 selected type roots; real application feedback remains separate.

Warm query timeout diagnostics also retain the last of six fixed child steps and the actual parent stage/advance/terminal flags. Each mark uses the existing owned channel and request lifetime; it grants no proof, completion or budget extension. Missing marks remain unobserved. This narrows a future failure and does not establish the cause or repair the observed application timeout.

## Billing plan and sandbox consumer qualification

Qualify the metadata catalog, Usage quota refusals, and the Stripe Managed
Payments sandbox through a packed consumer. Exercise the signed webhook
through native HTTP ingress, including a repeat delivery and a downgrade
that preserves records, before widening profile adoption. Verify introductory
discounts across scheduled invoices and the first bill after a free trial.
Check eligibility and the offer cutoff through the packed consumer.
