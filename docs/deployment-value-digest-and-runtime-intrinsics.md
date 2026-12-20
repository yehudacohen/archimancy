# Deployment digests and runtime intrinsics

`@archimancy/deployment-contract/value-digest` exports the same synchronous
`digestApplicationDeploymentValue` contract as the package root. Node's export
condition uses native SHA-256; the default export uses the portable SHA-256
implementation. Both run the existing application-deployment Canonical JSON v1
policy on every call. Root imports remain portable. There is no input or proof
cache, caller-provided hasher, or authority change. Source TypeScript aliases
use the portable declaration; Node Vitest aliases select the Node adapter.
Packed Node and browser/default resolution must be checked separately.

Callback serialization can materialize `structuredClone`, `TypeError`,
`RangeError`, `EvalError`, `ReferenceError`, `SyntaxError`, `URIError` and
`AggregateError` from the runtime global only after inspecting the actual
source module. A visible authored declaration or import takes precedence.
Unsupported lexical shadows and shadowed `globalThis` are not replaced with a
runtime global. Source modules and constructors are not run by serialization;
unknown captures and unavailable source continue to refuse. The ordinary
callback preparation key, exact-source reproof, command/workflow purity checks
and private provider binding checks are unchanged. These names are not added
to the unconditional free-identifier allowlist.

This source correction does not qualify a generated/installed workload,
workflow invocation, application readiness, consumer integration or edit
latency. The same exact artifact, current unit and original application path
must still satisfy their existing guards and measurements.
