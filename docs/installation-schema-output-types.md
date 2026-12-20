# Installation schema output types

The `app(name, { spec, status })` builder exposes the validated ArkType object
output to installation values, namespace resolvers, configure callbacks and the
returned builder. ArkType's raw generic may contain default markers; those are
schema metadata, not application values. A defaulted bounded integer is therefore
a `number`, and a nested defaulted boolean is a `boolean`. Discriminated unions
remain available for narrowing.

The authored schema remains intact for runtime validation and structural schema
projection. This is a TypeScript authoring correction, with no change to persisted
installation identities, provider data or generated runtime ABI. It does not make
arbitrary JavaScript morphs deployable: existing supported structural-schema and
target validation rules still apply. Nor does this change add local deployment
input defaulting; each target's existing input validation remains authoritative.

`application-installation.vertical.test.ts` includes compile-time assertions for
defaults and union callbacks, and validates accepted/defaulted and rejected input
through the public installation model. Package typechecking is required: a Vitest
run alone cannot prove the compile-time regression is fixed. Downstream exact
package consumption and the original installation journey remain separate checks.

## Generated agent materialization

Generated agents reuse the pure deployment resolver through the focused
`@archimancy/deployment-compiler/installation-materialization` entry point. The
resolver accepts a concrete JSON installation spec or a lazy loader. It loads the
spec only when a supported schema reference needs it; literal providers remain
independent of an installation document. Missing exact references omit their
object fields. Explicit false, zero and null remain values; missing or structured
values interpolated into text fail. This is materialization, not schema validation
or a credential defaulting service. Target schema validation and required runtime
provider strings retain their own checks. No credential is fabricated.

The generated-agent fixture executes emitted profile/provider selection with an
omitted optional key, an explicit key and a literal provider. Its worker measured
2,202,208 bytes after sharing the resolver, versus the previous 2,200,000-byte
ceiling. The reviewed source budget is 2,210,000 bytes; this small explicit increase
accounts for maintained materialization semantics and is not a latency or memory
qualification. Original installed startup remains a separate acceptance check.
