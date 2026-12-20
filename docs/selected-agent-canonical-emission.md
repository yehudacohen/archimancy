# Selected-agent canonical emission

The compiler pipeline now carries its selected authored graph, implementation plan
and declared non-secret configuration to agent emission. The emitter reuses
`applicationImplementationGraphSelection` (now exported by deployment-compiler)
to validate application, inference/model identity, exact provider correspondence
and concrete configuration before emitting code. Execution configuration descriptors
are validated before the emitter reads config.ai. Authored graph, plan and declared
configuration inputs remain compiler-owned data, not hostile-object admission inputs.
It records plan and selected AI configuration digests alongside the binding and implementation IDs. These are
provenance, not permission; existing operation and workload authority checks remain.

The bounded canonical path supports deterministic inference or an external
OpenAI-compatible backend (`AI.envoy`, provision false), one backend per selected
logical route with fallback disabled, explicit endpoint/model and supported URL
protocols. It emits no runtime installation/profile/target selector or installation
materialization import. Unselected implementation configuration is not needed.

Profile-specific builds that use installation-bound provider configuration must
pass the authored instance manifest with `archimancy build --instance <path>`; the
CLI forwards that concrete spec to the compiler before selected-agent provenance
validation.

Credential-free inference emits no API-key environment read, including when an
unrelated ambient key exists. A named v1 Secret can be projected only when the
compiler host projection is explicitly Kubernetes and its namespace is the workload
namespace. Only its declared name/key is mounted; the generated runtime requires
that key. Generic environment Secret bindings, foreign namespaces and unsupported
host projections fail before emission. This is not a native Secret loader. Managed
inference and broader fallback/provider shapes remain outside this canonical slice.
The pre-existing noncanonical emission path remains for compatibility; it is not
extended or evidence of provider-binding convergence.

Relevant tests: `selected-agent-configuration.vertical.test.ts` exercises authored
selection, configuration/provenance failures, installation-materialized provider provenance,
credential-free/named-Secret emission
and the actual compiler pipeline; `ai-provider-configuration.vertical.test.ts`
retains typed configuration validation. The installed dependency-resolution
character remains owned separately. No package size limit is raised.

Native credential admission, private constructor wiring, endpoint/readiness and
current authority, maintained source integration, exact packed consumer compilation
and retained-state migration remain open. Synthetic model configuration is not a
selected or qualified real model, and supplier tests do not establish product or
runtime acceptance.

The graph-selection function and correspondence type remain reachable from the
deployment-compiler package root for first-party compiler use. Their explicit public
inventory disposition is **internal / opaque**, owned by provider-resolution; JSDoc
does not hide those exports. This is not a supported application-authoring API.
