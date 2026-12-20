# RFP draft: Protected query disclosure and confidential continuation

**Status:** Proposed design only. Not accepted for implementation, not a supported public API, and not a runtime or consumer qualification.
**Intended maintained home:** docs/rfp-v09-protected-query-disclosure-and-continuation.md
**Source cutoff:** e5b45d51c9764a98f03fd7dea0072d8a20654a19 with its preserved working overlays.
**Scope:** One operation, one selected PostgreSQL authority, private control reads, a framework-owned local disclosure commit, and finite confidential cross-request continuation.
**Priority:** Follow the completed compiler/artifact dependency. An actual original-journey failure takes priority over this design.

## Problem and decision

An authenticated public operation may need private control records to decide whether a bounded result may be disclosed. Its caller must not acquire general read rights on those controls. A committed withdrawal must prevent a pending lookup from subsequently committing a protected disclosure. Continuation must not expose its private state, outlive its authority, or revive after an intervening withdrawal and reactivation.

Treat these as one contract. A dependency array is not a grant. A repeatable-read snapshot is not a post-await revocation fence. A signed base64 payload is not confidential. A second independent transaction that merely checks authority, followed by an unprotected return, is not an atomic disclosure boundary.

The proposed first implementation uses the existing selected model authority and its commit frontier, together with a provider-private continuation record. It reuses the maintained signed-envelope codec only for integrity of an opaque random reference. It introduces no new cryptographic algorithm. It does not give application code raw tenant SQL, a replacement principal, an ambient privileged context, a public control-model endpoint, or a second provider-selection mechanism.

No public method names or throwing placeholders are introduced by this document. Authoring and lowering must express the semantic slots below before an API is proposed as implemented.

## Existing seams and their limits

| Maintained seam | Reuse | Limit that remains |
| --- | --- | --- |
| Declared model views and additional reads in application-queries.ts | Operation identity, typed input/output, declared model dependencies, existing admission | Additional reads do not override row policy or issue private control authority |
| Native-model client installation | Required declared clients and same selected model authority | Ordinary clients cannot become privileged merely because a handler requests them |
| ApplicationRelationalContext.snapshot | Same admitted context, same binding, consistent read snapshot | The full authored callback currently runs inside the snapshot; it is not the proposed callback-free disclosure transaction |
| archimancy_model_change_commit_frontier | Existing provider-local serialized model change position | Not the context-filtered event sequence; writer coverage and new local disclosure protocol must be qualified |
| NativeModelRecordingClock / decision frontier | Owned attempt, joined observations, lock/time/mutation ordering | Its time value is not a new authority revision or proof of output delivery |
| Query gateway admission and output validation | Existing request authentication, operation authorization and output budgets | Signal-output capability authorization is not a universal private-control withdrawal check |
| SignedEnvelopeKeyProvider and signed-envelope codec | Purpose, key identifier, validation, bounded encoded size, integrity | Expiry remains optional in the generic codec and encoded payload remains readable |
| Transaction-owned ApplicationModelQueryCursor | Existing cursor semantics inside one participant transaction | Not a serialized cross-request confidential continuation |

Current Source landmarks:

- relational-runtime.ts:263-297 establishes the existing read snapshot and runs its handler.
- relational-runtime.ts:540-558 increments the commit frontier and appends a model change in the same transaction.
- model-command-postgres-runtime.ts:3484-3504 performs the corresponding native model change append.
- relational-runtime.ts:564-573 owns the singleton frontier and change-log migration.
- query-gateway.ts:234-287 admits a query, produces a snapshot, signs a cursor and returns it.
- native-model-recording-clock.ts owns an exact SQL attempt; copied clocks or values do not create authority.
- runtime/signed-envelope.ts exposes the existing asynchronous key provider.
- core/signed-envelope.ts:75-90 validates lifetime only when expiresAt is present.

These are Source observations. No new database, SDK, runtime, cryptographic probe or concurrency test has executed for this proposal.

## Trust and effect boundary

This proposal does not sandbox ordinary Node/JavaScript application callbacks. Giving a callback materialized private values gives that code the ability to copy, retain, log, send or schedule use of those values. Closing its database client, ending AsyncLocalStorage scope or denying a later disclosure cannot revoke those copies.

The intended guarantee is conditional: trusted, explicitly effect-qualified preparation plus framework-owned protected result adapters. The framework must keep its own protected bytes and supported adapter dispatch behind the local commit; it cannot promise that arbitrary application code has no other output channel. Current query.run callbacks are ordinary JavaScript, not an enforced private-data execution boundary.

For example, a callback can append a private value to another array or send it through an unmanaged API before returning a candidate. A later frontier mismatch does not undo that action. This is a counterexample to universal escape prevention, not an approved implementation pattern.

Preparation qualification must cover the actual selected code and dependencies, diagnostics, error paths, background scheduling and every outbound effect. It cannot be issued by a request/DTO, a trusted:true declaration, a body hash alone or a list of model dependencies. Raw/unclassified I/O does not qualify for a strong protected-operation claim. Ordinary structural tests or an effect declaration do not prove absence of arbitrary JavaScript effects. No existing qualification issuer for ordinary query.run callbacks is established here: the implementation must supply and qualify the exact supported preparation/effect route. A nominal callback or reviewed body digest alone must not be presented as an enforced no-I/O guarantee.

A stronger contract against arbitrary preparation code would require an actually enforced data/effect boundary, or keeping private values entirely within framework-owned execution and allowing only an adequately constrained projection plan. Neither enforcement is supplied by today's JavaScript view handler. If the selected implementation requires that stronger guarantee, this first design remains unsupported rather than borrowing the Rust/WASM host sandbox or assuming managed-client closure enforces it.

The existing security-model document describes the Rust operator's WASM import boundary. It is not evidence of a sandbox around this Node query path. The accepted effect-safety RFP also explicitly excludes sound inference of arbitrary JavaScript effects.

### Fit to the accepted private-reader requirement

The accepted requirement retains owner-scoped private controls, all participating withdrawal paths, negative-key insertion and a local framework disclosure commit. This design addresses that local database/owned-adapter order only when the exact preparation and effect channels satisfy the trust/qualification conditions above.

It does not yet establish the full required treatment of facts and private diagnostics during pending lookup. The owning application implementation must demonstrate that its actual preparation, logging, error and result channels remain within the qualified protocol; alternatively, the supplier must implement the stronger enforced boundary before claiming fit. No consumer requirement is weakened, no policy question is silently answered on its behalf, and no original journey is unblocked by this proposal.

The supplier owns the generic supported execution/adapter qualification and any actual enforcement it claims. The application owner retains its safe page projection and exact Source/effect adoption. This is an implementation acceptance obligation, not a request for a new human or coordinator approval gate.

### Asynchronous lookup contract

An asynchronous preparation lookup must be a specific declared, trusted/effect-qualified provider method. A plain promise callback is not such a contract. Qualification must identify:

- Exact finite public subject/fact identifiers and already-authorized request fields the lookup may consume. Private control rows, owner bindings, counters and credentials must not be passed to an arbitrary lookup or included in its logs/errors.
- Bounded returned fact/page DATA and its actual origin and fact-snapshot/frontier semantics. Returned DTOs or hashes do not issue private read or disclosure authority.
- The authority and data dependencies used by the lookup and projection. Mutable rights must participate in the qualified local authority order. A different store's fact frontier is a separate fact boundary, not the authority position P.
- Actual external effects, telemetry/error paths, cancellation and joining behavior. No captured/unjoined work or unfenced side channel may be silently included in the protected claim.

For initial qualification, data used after the read phase must either belong to the declared consistent read, or have a separately qualified immutable/snapshot binding that the operation actually validates. An arbitrary unversioned remote response cannot be called the same snapshot. A remote mutable authorization decision cannot be smuggled in as a data binding or a fresh network check.

Application preparation code and its selected provider dependencies are trusted to honor that declared channel contract. They are not prevented from violating it by the current JavaScript runtime. If the required lookup cannot satisfy this explicit effect/dataflow contract, the stronger operation remains unsupported. This is not a declaration that existing callbacks or capability methods already have that qualification.

## Required declarations and issued objects

A protected operation must have finite, compiler-validated declarations for:

1. The existing operation identity, purpose and selected database binding.
2. Public subject selection, authenticated principal/tenant scope, and its existing admission policy.
3. The exact private control models and allowed read purpose. Model-owner policy must explicitly admit this operation-private read; ordinary public model policy remains unchanged.
4. Mandatory owner/subject relations and row/field restrictions for those private reads. A user-supplied owner identifier or an already public fact identifier is not sufficient authority.
5. All mutable authority inputs and all supported mutation paths that can withdraw access, remove a subject, insert an absent control key, change an association, or retire an issuer namespace.
6. The database/authority incarnation and continuation namespace, required lifetime/size/count budgets, key binding and retention policy. Visible purpose/key identifiers must be public-safe fixed/opaque labels, not private Secret references or provider credential locators.
7. A protected result transport that must pass through the framework-owned local commit. Ordinary unmarked query returns do not acquire this guarantee.

Runtime instances must issue nonexportable, operation-bound state for the private read, read stamp, prepared result and committed result. Matching JSON, hashes, DTOs, model handles, copied declarations or caller traits cannot issue them.

The private read capability is read-only and valid only inside this exact admitted operation and its framework-owned read phase. It is bound to operation, database incarnation, principal/admitted context, subject scope, selected control declarations and attempt. It must not be reusable through an ordinary model client, sibling operation, nested unrelated snapshot, later callback, workflow, or continuation supplied by a caller.

A new operation-private policy clause must be explicitly lowered by the model policy owner. Do not impersonate a control owner, replace the admitted principal, bypass all RLS, use a superuser connection, or infer rights from the additional reads list. The runtime must preserve mandatory scope independently of an authored where clause. Missing or unsupported policy lowering refuses the protected operation.

## Staged read and preparation

Do not put an arbitrary asynchronous application handler inside a newly privileged SQL transaction.

The protected path needs a finite, compiler-issued typed read plan. Authored planning occurs before the database read phase; actual SQL/parameter execution under that plan is framework-owned. Materialized control values are sensitive inputs to the exact trusted/effect-qualified preparation. Authored page construction and any asynchronous lookup run after the read transaction has closed. Managed database clients and private read capabilities cannot remain usable, but closure does not revoke copied values; the trust/effect boundary above remains mandatory.

This staged form is a new contract requirement, not a claim that the current view implementation signature already provides it. It must reuse the maintained typed model/Drizzle plan boundary where possible. Unsupported query wrappers, dynamic unregistered dependencies, undeclared control models, or plans that cannot be scoped safely refuse instead of falling back to raw SQL.

Inside the one selected read transaction the framework:

- Installs the exact admitted context and the operation-private read scope.
- Executes the finite subject, fact and control plans under the same consistent snapshot.
- Captures the database incarnation, authority namespace and the singleton model commit position in that same snapshot.
- Records the exact operation/principal/query/input/subject binding.
- Closes all read scopes before invoking authored asynchronous preparation.

The framework then validates and serializes the bounded output before entering the disclosure transaction. It retains a private immutable copy of the exact bytes intended for the adapter. A mutable Buffer, getter, later serializer or user callback must not change those bytes after the final check.

The read stamp is a private negative validation input. It is not a public query watermark, a grant or a live reference reconstructed from a continuation.

## Local disclosure commit: reuse the existing frontier conservatively

The proposed baseline reuses archimancy_model_change_commit_frontier. It does not add per-product locks or assume a missing row is locked.

The conditional SQL reasoning follows PostgreSQL 17's documented [Read Committed locking reads](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-READ-COMMITTED) and [row-lock conflicts](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS): the locking read can return a concurrent writer's updated committed row, and FOR SHARE conflicts with the frontier UPDATE. These public documentation facts support the model, not actual database or selected-provider qualification.

For a prepared candidate with captured position P, the framework opens a short READ COMMITTED transaction on the SAME selected authority. It acquires a shared row lock on the singleton frontier and reads its current position. PostgreSQL must return the current locked row after any prior conflicting writer commits; a stale repeatable-read snapshot is not used for this phase.

The framework requires:

- The same verified database/authority incarnation and operation definition.
- A still-valid admitted authority whose mutable revocations participate in this local order.
- Current frontier position exactly P.
- Matching principal, query, input, subject, namespace and continuation bindings.
- A live attempt, unexpired required lifetime, unconsumed continuation and intact private prepared bytes.
- Any namespace/key-retirement state required by the local contract to remain current.

It then atomically consumes the incoming continuation, if any, records the local protected-disclosure commit, and inserts the next opaque continuation record, if any. Only after actual transaction commit may the owning adapter obtain the private prepared bytes. The commit receipt is an issued same-operation object; a matching DTO is not sufficient.

This is provider-private, NON-ADVANCING bookkeeping: it must not use an ordinary managed-model change append that increments the frontier. Advancing P while issuing a continuation bound to P would invalidate that continuation immediately; upgrading the held shared frontier lock could also deadlock competing finalizers. These bookkeeping rows are not application models, control grants or hidden untracked authority writers. They are accessible only to the framework protocol.

Namespace retirement, key-epoch retirement and any actual rights change are different: they DO participate in the authority frontier in their own qualified mutation transactions. They must not be smuggled into this non-advancing disclosure ledger. The disclosure transaction only verifies their current state.

This transaction performs framework-owned bounded SQL only. It does not run authored callbacks, network/KMS requests, remote authorization calls, fact-page queries, user serialization, telemetry callbacks or arbitrary promise factories while holding the frontier lock.

Signing and other asynchronous preparation happen before this transaction. The local key/issuer namespace policy must make any required retirement decision part of the same authoritative order. A remote key or authorization provider that cannot supply that participation is not silently qualified.

### Why this orders withdrawal

The following argument is conditional on complete participating writer coverage:

- Every effective control mutation commits its data change and an increment of the same frontier in one transaction.
- If withdrawal W commits before disclosure D obtains its current locked row, D observes a different position and refuses.
- If D holds the frontier lock first, W cannot complete its frontier update and commit until D releases it. D can therefore commit before W in the local authority order.
- If W rolls back, its position increment rolls back too. There is no committed withdrawal to order before D.
- A new tombstone at a previously absent key still increments the frontier. D does not rely on locking only an existing tombstone row.
- Withdrawal followed by reactivation advances the position again. Equality with an older continuation's position cannot be restored by reactivation.

This is a conservative whole-authority fence. An unrelated managed model commit also invalidates the candidate. Under high write rates it may repeatedly refuse. No high-churn throughput, eventual successful page, millions-of-record scale, or selective invalidation claim follows. A later partitioned authority frontier would require its own complete writer/negative-read/lock proof; it is not part of this first design.

Use the existing monotonic transactional commit position, not max(sequence), wall time, model body hashes or caller-supplied revision strings. Require exactly one valid singleton row and compare canonical lossless bigint values, never an unsafe JavaScript Number. Missing/reduced/malformed position, overflow, unqualified reset or incarnation uncertainty refuses rather than treating the position as zero. Event allocation sequence and context-filtered invalidation sequence are not substitutes for this serialized commit row.

### Writer participation and lock composition

The two inspected append sites are reuse candidates, not proof that every writer of every prospective control model participates.

Qualification must trace the actual generated model update/delete/create paths, participant edits, missing-target insertion, retained/recovery paths and provider execution. An authoritative writer that can bypass the append invalidates the strong protected contract. Raw/external SQL, trigger-based imports, separate databases and unsupported providers remain unqualified unless their owning implementation proves atomic participation.

Do not solve this by silently adding new triggers or by wrapping existing model operations into product stream-first operations. Existing business/model/stream lock ordering must be preserved. The new disclosure transaction locks the frontier and its own private bookkeeping only; it must never acquire a model row, model change-scope lock, fact stream lock or authored participant after that frontier lock. This restriction includes implicit locks or reads introduced by foreign keys, triggers, policies and deferred constraints. Private bookkeeping must not have business/control-table foreign keys or trigger/policy callbacks that reverse this order. Framework namespace and continuation bookkeeping use one consistent order after the frontier.

If the current writer lifecycle cannot satisfy this composition, the implementation must resolve it at the owning model/transaction boundary before support is claimed. A deadlock retry or a second independent transaction is not a correctness proof.

## Exact authority, expiry and cancellation semantics

All mutable rights relied on by this guarantee must be represented in the same authoritative order. Current immutable policy values are not invented as mutable writers. Any future visibility, service-area, account-revocation or kill-switch writer must participate before that selector becomes usable by this protected operation.

An external identity/session service may authenticate a request. That alone does not prove atomic ordering of a later external revocation with this database commit. Initial provider support must either supply a locally participating revocation/admission fence or explicitly refuse the stronger protected operation for that binding. A fresh network check followed by an independent SQL commit is insufficient.

A cancellation or authority loss observed before the final SQL attempt is dispatched prevents that attempt and prevents disclosure. Once a final transaction is in flight, a local AbortSignal, timeout or stop request is not proof that the provider rolled it back. An effective revocation/cancellation fence that commits earlier in the qualified database order must deny the disclosure; an unconfirmed cancellation request has an uncertain outcome until joined evidence resolves it.

A returned commit must still pass the owning adapter's cancellation/expiry/current-attempt checks before any private bytes are dispatched. A cancelled adapter may suppress delivery even when the database has actually committed and consumed a reference. It must record that distinction instead of rolling back history or making the reference reusable. Network receipt is never called atomic with PostgreSQL.

Expiry is mandatory at the final database decision and again before the adapter dispatches bytes. Validity is strictly now < expiresAt, including equality-at-expiry refusal even though the reused generic envelope validator has its own compatibility behavior. The provider's trusted clock and clock-regression policy are part of qualification. SQL decision time, transaction commit confirmation and remote receipt remain different events; no precise remote delivery-before-expiry or preemption of an in-flight COMMIT is claimed.

Every supported framework transport adapter must keep its marked private result bytes behind this commit. Framework-owned timeout/error serialization, observation, subscription and workflow-result paths must obey the same boundary and avoid raw private error text. Arbitrary application logging, unmanaged network APIs, retained closures and background tasks are not intercepted by that adapter rule; their absence or approved behavior is part of exact preparation/effect qualification, not an automatic runtime guarantee.

Unknown commit outcome stays unknown. No framework-owned protected result is emitted on an unconfirmed commit; no automatic retry issues a new continuation or pretends the previous reference was unconsumed. A supported bounded receipt lookup may establish the exact previous outcome but cannot itself grant a fresh result or revive expired authority.

## Confidential continuation: opaque record plus maintained integrity

Choose a server-retained opaque reference for the first implementation, rather than adding encryption to the existing plaintext cursor format.

The visible token contains only protocol/format metadata, a cryptographically random opaque reference, and the maintained envelope's purpose/key-id/issued/expiry metadata. It contains no counters, offsets, private diagnostics, control values, owner identity, private model names, source associations or cleartext principal. Token length and format are checked before lookup. Visible envelope metadata, token length, request timing and access patterns are not claimed confidential; private record storage and the selected provider's at-rest protections remain separate trust obligations.

Generate at least 256 unpredictable reference bits using the maintained platform cryptographic randomness boundary. The reference is namespaced and each record also binds the exact signed issuance/expiry/key metadata. Collision insertion must fail closed in this first implementation; it supplies no automatic reference-generation or operation retry. Never overwrite an existing record or intentionally recycle a retired reference.

A finite store cannot promise that random values never collide across all deleted history. The security contract does not rely on that claim: it requires live namespace/reference uniqueness, cryptographic unpredictability, exact issuance-metadata equality, mandatory expiry and namespace retirement. An old signed token must not select a later record merely because an opaque reference happens to repeat after retention. Tests must exercise this retained-history case explicitly.

The existing SignedEnvelopeKeyProvider supplies integrity keys at the existing trusted secret-holding boundary. No key comes from a request, manifest hash, principal ID, public context or guessed environment default. The signed payload is the opaque reference, not the private progress state. Existing signed-envelope payload encoding remains readable and is not relabeled as encryption.

A provider-private bounded record holds:

- Exact application/operation/query/purpose/schema and database incarnation.
- Admitted principal/tenant/context, subject and issuer namespace bindings.
- The captured authority commit position and original absolute expiry.
- Private page progress/fact frontier and bounded diagnostic state.
- A unique attempt/consumption state and any exact local disclosure receipt.

Record lookup is available only to the framework continuation owner and exact admitted operation. There is no public model read/list endpoint, control-table grant or general token-store client.

The protected wrapper requires expiresAt even though the reused generic codec permits omission. Encoded issuance, expiry and key metadata must match the private record exactly; expiry must be strictly finite and obey the trusted operation policy. Every subsequent page inherits the ORIGINAL absolute deadline; page advancement, reauthentication, process restart, reactivation or key rotation cannot extend it.

Required deployment policy must bound token bytes, record bytes, prepared output bytes, dependency count, candidate duration, final commit duration, per-principal/tenant/global retained count and bytes, and maximum absolute lifetime. Missing, non-finite, unsafe or client-controlled budgets refuse before use. This proposal does not change existing runtime caps or assign unreviewed new production defaults.

Verification rejects unknown/retired keys, malformed purpose, mismatched bindings, expired records, invalid namespace, absent records, consumed references and current authority mismatch. A generic unavailable/denied response must not disclose which private binding or record existed. Framework-owned continuation logging and observations remain payload-free and bounded; this statement does not intercept arbitrary application console, network or scheduled effects.

Key rotation can retain an older verification key only within the explicitly qualified finite policy. Immediate namespace retirement is a local authority event, not inferred from a remote key provider cache. Old verification keys cannot bypass a retired local namespace or changed authority position. Providers without qualified retirement/rollback behavior cannot claim that guarantee.

Concurrent uses of one reference serialize under its private record lock after the frontier lock. At most one use may commit. Replays do not produce another page or reset expiry. An uncertain/lost network response does not automatically authorize reuse. Any eventual idempotent replay facility must recheck current rights and return only the exact previously committed protected bytes; it is not assumed in the first implementation.

Expiry cleanup is separate from authorization. An expired retained record remains unusable even before deletion. Garbage collection must use a declared finite owning lifecycle and quotas, preserve required receipt history, and never reset the authority frontier/incarnation. This document grants no existing-data cleanup.

## Recovery and migration

The protocol requires a verified authority incarnation. Dropping/recreating the model change tables, restoring an older backup, rewinding a namespace or changing policy/key meaning must not make an old reference valid.

Normal process restart may continue an unexpired reference only with the same verified retained database, schema, namespace and key policy. Restore/rebuild or uncertain physical identity requires a qualified anti-rollback incarnation transition, or invalidation of every older namespace before protected service resumes. A database-local value restored together with all records is not by itself an anti-rollback proof.

Schema migration must preserve frontier monotonicity and classify old continuation formats. No silent legacy plaintext reader, old token-store alias, DTO-to-issued-object reconstruction or privilege fallback is supported. Unsupported old state remains closed with an explicit migration disposition.

The selected profile remains the only provider assembly selector. No new target, ambient default store, independent lease, second local executor or hidden provider inference is added.

## Coupled implementation map and qualification

This is one future implementation boundary, not three independently launchable helpers:

| Owner module area | Required work |
| --- | --- |
| Application query/model declarations and normalization | Finite protected-operation descriptor, model-owner private read purpose, typed staged plan, writer participation requirements |
| Native model wiring and model policy lowering | Exact issued read client, mandatory scope, unchanged public/RLS policies, no principal substitution |
| Relational/native model transaction runtimes | Same-authority snapshot stamp, actual writer participation, callback-free final frontier transaction, unchanged business lock order |
| Query/HTTP and any supported adapter | Private prepared bytes and issued local commit gate before every marked disclosure |
| Framework private continuation storage | Bounded records, atomic consume/next issuance, namespace, expiry, recovery and ownership |
| Runtime signed-envelope reuse | Existing key provider/integrity, mandatory wrapper expiry and opaque-only payload |
| Compiler/provider validation and artifacts | Selected concrete binding, capability and unsupported-path refusal, complete coupled materialization |
| Docs/release/backlog and consumer adoption | Supported limits, exact current package cohort, real provider/concurrency/recovery evidence |

The first source batch must include meaningful neutral controls for all of the following:

1. Dependency declaration or DTO alone cannot grant private reads; foreign operation/principal/database/subject, forged/copy/retired capabilities and escaped clients refuse.
2. Normal public private-model reads remain denied; the exact admitted protected read works without changing principal or broad RLS.
3. Writer-before-reader, writer-during-preparation, reader-before-writer, rollback and unknown commit outcomes have the declared local order.
4. Absent tombstone insertion, subject deletion, association change, suspension/reactivation and every real participating writer invalidate old candidates.
5. Untracked/external writer, remote unqualified revocation, cross-provider transaction and unsupported plan fail qualification.
6. No authored/network callback runs inside the final transaction; no model/stream lock is acquired after its frontier lock.
7. Concurrent continuation use has one committed winner; no automatic reuse after uncertain outcome. Continuation bookkeeping leaves the frontier unchanged; rights/namespace retirement advances it. Removal of that distinction must fail the controls.
8. Purpose/principal/input/incarnation/namespace, required expiry including exact-expiry refusal, absolute lifetime, size/quota and key retirement/rotation negatives. Repeated reference after deletion cannot alias an older signed issuance.
9. Opaque token/observations reveal none of the private progress fields; guessing and cross-principal reuse disclose no private existence.
10. Each supported framework HTTP/workflow/subscription/error/cancel adapter cannot emit its marked private output before confirmed local commit. Characterize an ordinary callback that copies or emits a private value before return: the unqualified path is outside the guarantee, not falsely asserted blocked. Qualification must cover actual preparation/diagnostic/effect channels. Cancellation during in-flight commit is not fabricated rollback; committed-but-suppressed delivery preserves consumption. Clock regression and post-commit expiry suppress owned adapter output under qualified policy.
11. Restart with retained state, restore/rollback, schema/key migration and expired-record retention preserve the failure rules.
12. Removal controls fail when the private client binding, writer append, current frontier equality, commit gate, one-time consume, expiry or adapter gate is removed.

Pure callbacks or in-memory transaction fakes can qualify decoder/state-machine components only. Real selected PostgreSQL tests must establish row-lock/commit/rollback behavior, RLS/private access and actual conventional writer participation. Exact packed/installed receiving and the original application operation remain separate acceptance. No source count or design review closes them.

## Readiness and estimate

Implementation is not selected by this draft. Consequential design/security review must first resolve:

- Exact typed staged-plan and model-owner private-policy lowering without ambient privilege.
- Complete current writer participation and whether the coarse global frontier is acceptable for the initial workload.
- The selected admission/namespace/key revocation and anti-rollback qualifier.
- All marked result adapters and retained-state migration limits.
- Exact trusted/effect-qualified preparation and the accepted application's fit; any stronger automatic escape-prevention requirement needs real enforcement, not the ordinary JavaScript callback.

There is no missing human preference in this list; these are owning technical design/qualification obligations. Unsupported bindings must refuse rather than receive a temporary bypass.

Rough owner estimate after those choices hold: 3-5 working days for a coherent PostgreSQL source slice and meaningful local controls, then 2-4 working days for real concurrency/RLS/recovery and artifact qualification. Confidence is low before writer, adapter and admission coverage are demonstrated. Consumer integration and a selective high-churn frontier are outside that estimate.

Keep the completed artifact and original consumer work unblocked. This design adds no original-journey retry, runtime selection, permission, public API promise or customer stage.
