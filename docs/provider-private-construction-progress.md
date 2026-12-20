# Canonical provider-private construction

## Selected identity admission

Provider-private IdentityProvider values remain inert during authoring, including
when mixed with concrete implementations in a qualified profile. Gateway
registration records an intentional failure callback instead of constructing the
provider or treating its placeholder as a live authenticator. The selected
managed workload must replace that callback with its actual constructor instance.

Fetch/ApplicationHost, typed HTTP and reactive query gateways use the same private
identity resolver. They preserve compiler-owned profile authority, exact Secret
key mounts, constructor validation and receiver-bound authentication calls.
Reactive gateways also use the constructed provider's readiness callback and
close its private database clients and file watches on shutdown. Optional
authentication, when required, invokes the provider's declared method; an absent
method or rejected credential is not silently converted into an anonymous user.
Concrete selected branches retain their ordinary serialized callbacks.
Compiler-recorded authentication origin keeps an explicitly supplied gateway
callback authoritative. Compiler-inferred HTTP and browser receivers are marked
as identity-provider admission and hydrate the selected provider automatically.
No new authoring option is required.

Shorthand constructor/validator properties retain the original source identifier
and callsite position. A contract predicate such as `const validate =
IdentityProvider.accepts` therefore does not create an invalid synthetic source
position during discovery.

Source and generated-runtime controls are not installed-consumer or real identity
qualification. This admission integration reuses the existing private runtime;
it does not complete every canonical dependency-construction path described below.

## Canonical dependency construction status

The accepted authority is the resolved `ApplicationImplementationPlan`. Compiler
pipeline profile selection already creates the execution graph before workload
emission. The legacy `defineApplicationProviderRuntime` workflow path instead
uses `schema.spec` discriminator branches and Kubernetes Secret mounts. Extending
that branch machinery would not implement canonical provider construction.

An internal runtime boundary, `constructApplicationImplementationRuntime` in
`packages/archimancy/src/application-implementation-runtime.ts`, now constructs one
implementation from prepared dependency operations. It captures the selected
plan, constructor and guard, checks exact dependency coverage and plan digest,
implementation identity, capability/qualifier and required guarantees, and
projects only declared operations into immutable private slots. It rejects
accessor-backed handle identity/operation fields and getter-backed operations
without evaluating them. Extra operations in a prepared
handle never enter the constructor's view. Managed operation functions retain
their own current-authority and failure behavior; constructor/guard failures do
not disclose raw causes.

This is an internal building block, currently not called by generated workloads.
It is not a second resolver, provider registry, credential loader, readiness
observer, authority issuer or effect protocol. Supplied operation handles must
already be admitted by their owning runtime. Matching a plan digest is necessary
binding validation, not proof of permission. The host owns construction order,
shared instance reuse, resource lifetime and cleanup after partial construction.

The remaining integration must:

1. Qualify the selected constructor and private dependency projections in an
   exact packed product plan and the real generated workload. The source path
   below does not by itself prove physical construction.
2. Prepare host-owned database and WebSearch handles only after artifact,
   endpoint/credential, restricted-role, readiness and current authority admission.
3. Invoke this boundary from generated workload construction, retain one instance
   for shared dependencies, and close owned resources on construction failure and
   shutdown.
4. Qualify the packed application journey using the original command/reservation
   identity. Transport-local observations cannot manufacture usage or cost refs.

The framework and original E0–E7 journey remain incomplete until those integrations
and applicable profile qualification pass. Historical retained-state adoption is
not a prerequisite for a fresh development launch. See the accepted
[provider-binding RFP](rfp-v09-profiles-and-concrete-provider-bindings.md) and
[external capability contract](rfp-v09-external-capability-bindings.md).

### Provider-private PostgreSQL transactions

A selected provider constructor with `postgres: { primary:
TransactionalDatabase.named('primary') }` receives
`runtime.postgres.primary.transaction(async db => { ... })`. The callback receives
the Drizzle transaction for that exact selected dependency. It can use typed
table expressions, including writes and row locks. Await all database work
before returning from the callback. The returned promise settles after commit
or rollback. Keep outbound calls between separate transactions when they must
see committed checkpoints.

A provider that uses an existing helper typed only for
`Pick<ApplicationDatabaseClient<Readonly<Record<string, unknown>>>, 'transaction'>`
can pass `runtime.postgres.primary` directly. The provider owns its business
operations and can expose them to a typed HTTP handler via
`privateProviderOperation`. Keep the database inside that selected provider.
The controller still owns connection retirement, and the selected restricted
role still governs table access. Drizzle opens its pool lazily on the same
selected dependency. Providers using both transaction surfaces run separate
pools so the Drizzle codecs cannot alter existing SQL parameter semantics. Application-model trusted context and journal
semantics require their managed model execution path.

Generated typed HTTP and workflow bundles resolve Node dependencies from the
selected application entrypoint. The compiler uses its own installed dependency
roots after the application's lookup ancestry, even when a parent launches
compilation from another application's directory.

## Selected workload callable leaves

`privateProviderOperation(provider, "member.path")` is the deliberately narrow
application authoring bridge for a selected provider-private implementation. It
records a static callable member path against the concrete qualified binding; it
does not read the authoring placeholder, construct a client, resolve an
environment variable, or place a Secret in a callback closure. HTTP/native and
workflow lowering replace that inert declaration with a receiver-preserving call
into the one selected constructor instance. A missing member rejects inside the
workload before the declared callback can use an accidental public alias.

The selected workload still owns the existing exact read-only Secret key and
PostgreSQL projections, startup validation, readiness, rotation/revocation
restart, and profile/tenant isolation. Fetch-gateway actors, schedules and query
callbacks remain explicitly unsupported because they do not have that
server-private projection. This bridge is not an ambient-host fallback, an
implementation-object accessor, a generic configuration bag, or a replacement
for canonical plan-bound constructor admission. Packed downstream and original
application journey qualification remain open.

### Constructor source closure

`defineApplicationProviderRuntime(...)` is an application-owned callback
registrar. During compiler discovery, a named import of that public registrar
preserves authored provenance for its `construct` and `validate` callbacks before
the discovery bundle can rename local bindings. The generated selected-workload
module can therefore include the constructor's statically reachable module
helpers and imports. Property shorthand (`{ construct, validate }`) has the same
provenance behavior as explicit callback properties, independent of source
formatting. A missing, mutable, or otherwise unsafe closure remains a
fail-closed compilation error; this mechanism neither snapshots an ambient
client nor turns a Fetch, schedule, query, or browser callback into a
server-private execution context.

A private constructor may declare `postgres: { primary:
TransactionalDatabase.named('primary') }` before assembly profiles are built.
The qualified token resolves through the selected concrete profile; an
already-injected binding remains compatible. Unqualified or non-database
tokens fail at the constructor boundary. This avoids a duplicate unconditional
database binding solely to give a private constructor its selected SQL
dependency. It does not make legacy installation-discriminator selection a
concrete assembly binding.

A validated private constructor placeholder may be wrapped with
`defineApplicationCapabilityImplementation(...)` for a concrete assembly
profile. The wrapper admits only a placeholder whose source token is the
same provider token; arbitrary objects still must pass the provider's
`accepts` guard. This lets the selected profile carry inspectable
implementation identity and exact private construction provenance without
executing the constructor during authoring. Packed consumer planning and
physical execution remain separate qualification gates.

One provider constructor can serve several named assembly bindings: author
`defineApplicationProviderRuntime(Capability, options)` with the unqualified
token, wrap it once with `defineApplicationCapabilityImplementation(Capability,
...)`, then bind that implementation to `Capability.named('primary')` and
`Capability.named('secondary')` in separate profiles. The source token must be
the exact same object; a different token with matching text is rejected. A
constructor authored with a qualified token remains limited to that qualifier.
Each selected binding still has its own qualified graph identity. This reuse
does not change dependency projection or make a private constructor callable
outside its selected managed workload.

When a managed workload receives that selected assembly binding, its profile
environment and private Secret/PostgreSQL mounts use the one trusted selected
branch. A legacy identity selector in the same HTTP workload consumes that
same selected profile value; it does not create a second deployment selector
or a conflicting `ARCHIMANCY_PROFILE_VARIANT` binding. Inactive branch Secrets
remain outside the selected workload.

### Selected physical guarantee

The deployment compiler now carries the exact selected private constructor
descriptor from the authored graph into its physical provider graph. It checks
the assembly binding ID, implementation ID, profile digest, and configuration
digest when selection is repeated. A missing or mismatched descriptor fails
closed. Kubernetes planning may record a bounded static runtime-access
guarantee only when that selected constructor has closed callbacks, exact
read-only Secret references, isolated credentials, and selected PostgreSQL
dependencies. AWS remains unsupported for this private constructor path.
The descriptor is removed from physical provider configuration comparisons; it
is selection evidence, not another physical provider setting. This static
guarantee does not establish startup, readiness, recovery, or live cluster
qualification.

Starter Ory identity now selects the TypeKro platform stack through the
existing Archimancy identity contributor. That contributor declares independent
CNPG and generated Secret dependencies, then passes exact references to Ory.
Starter uses local-path storage and disables routes and sample upstream.
Changing an existing identity stack's physical resource identities requires
the accepted deployment-state migration protocol; a fresh plan is not
retained-state migration evidence.

The Kubernetes infrastructure discovery and generated Secret readers now
recognize Kubernetes' structured and `HTTP-Code: 404` not-found forms. A fresh
installation can therefore record an absent namespace and plan Secrets that
depend on it. Other API errors still stop planning. This is an absence
observation only; applying the namespace and Secrets remains behind the normal
deployment authority and readiness gates.

Coexisting infrastructure discovery also derives a listed item's API version
and kind from the exact Kubernetes list query when the API omits those fields
on each item. If an item supplies contradictory identity fields, discovery
fails closed; a real incumbent still participates in compatibility admission.
Coexistence is evaluated against provider family and ownership so unrelated
controllers and another application's fleet do not become false incumbents.
Shared provider siblings and competing CNI implementations still require exact
adoption or migration evidence.
