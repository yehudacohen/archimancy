# Native Local SignalStore database slot

The maintained workflow bootstrap requires ARCHIMANCY_SIGNAL_DATABASE_URL. Native
Local projection now reserves it for workflow and ApplicationHost artifacts
that already hold a selected PostgreSQL connection. Declared stream consumers
take precedence; otherwise one exact existing workload authority is required.
Multiple implementation/digest/adapter authorities refuse rather than picking
a first database. An existing slot must agree with that same authority. Missing
binding does not become an environment default or a new consumer membership.

The alias keeps the originating consumer/artifact proof and resolves through
the existing provider-owned restricted runtime capability. No URI is placed in
the plan and no role/grant/resource is added. The name is sensitive for child
logging. Ambient ARCHIMANCY_SIGNAL_DATABASE_URL never supplies the value. This
aligns the native path with the legacy Local framework alias; Kubernetes/AWS
issuance is unchanged. Distinct database names are not interchangeable.

Neutral regressions connect the genuine native signal-worker source emitter to
the selected contribution, exercise the host projection and actual capability
resolver, and keep missing-binding refusal. A clean-checkout revert control
omits the alias and makes the real-emitter agreement assertion fail. No original
application startup success is inferred from those regressions.

Sibling workflow slots are audited separately. Saga receipts use the declared
engine database authority, not the application's restricted connection; the
SignalStore alias must never be reused as an ambient Saga fallback.

Sibling audit: native Saga execution still requires the exact WorkflowEngine database Secret capability; it cannot reuse the application database grant. Workflow actor invocation also lacks its application-endpoint projection. These conditional cases remain unsupported and are separate from the SignalStore startup slot. Gateway namespace/pod/port and Local resource slots are supplied by the same-root gateway closure; Hatchet, framework, profile and declared database slots retain their existing scoped projections.

Successor scoping: the workflow emitter records signalDatabaseConnectionEnvName only when the validated workflow contract has signal effects. The digest-checked artifact inventory preserves that exact name; native projection requires a matching connection in the same workload/process scope. Signal-free workflows and hosts receive no implicit alias, even with several selected databases. Other stream consumers cannot choose or veto the declared signal authority. Missing declared connection and an existing alias with a different authority refuse. This supersedes the released role-based workflow/host alias rule.
