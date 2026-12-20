# Agentic Start inference configuration

The developer assembly profile must preserve the supplied inference endpoint,
model, credential Secret name and key. Its managed gateway implementation uses
`providers.inference` through the same installation references as the dedicated
profile. It must not replace those inputs with a hosted vendor or a free model.
Secret references remain references; profile authoring does not resolve values.
When the optional Secret data key is omitted, Developer, Dedicated and External
materialize the documented `apiKey` default through the typed installation
expression. The default therefore applies equally to direct values and values
selected from an Application instance.

The assembly-profile regression inspects the serialized AI implementation
configuration and requires the endpoint, model and Secret-name references. It
also rejects the former fixed hosted endpoint/model. This proves preservation
in the plan, not live model connectivity or inference-role quality.

The current developer assembly still declares a managed gateway. Choosing an
externally operated local inference service must use an explicit, inspectable
provider binding; a CLI target must not override that provider decision. The
compatibility installation path and assembly path require separate downstream
qualification until they agree on the same concrete provider. No automatic
hosted fallback is permitted by this configuration repair.

## Explicit developer inference provider

`agenticProfilesWith({ developerInference: (spec, context) => provider })` accepts
an explicit real inference provider (the currently supported `ApplicationEnvoyAIGatewayProvider`
contract). The same factory is used in the installation compatibility path and the
assembly profile. It can return `AgenticExternal.inference(...)` to consume a separately
operated model endpoint with `provision: false`, or a managed gateway provider.
This option does not make unrelated application services externally managed.

For example, an application can use `AgenticExternal.inference(spec.providers.inference,
context)` as the factory. Endpoint/model and Secret references remain typed provider
configuration. A local HTTP endpoint requires explicit `allowInsecureHttp`; accepting
that configuration does not qualify transport reachability or model quality. Factory
errors propagate; they do not cause selection of a default hosted provider.

Omitting the option preserves existing developer-profile defaults. No serialized
runtime schema or ABI changes; newly authored provider configuration must still be
rebuilt and qualified with the selected packages. Deterministic fixture providers
remain the starter option and are not accepted by this real-inference option.

## Local Codex development endpoint

Run `bun scripts/local-agent-inference.ts` on a developer machine with the
Codex CLI already signed in. It listens on `127.0.0.1:8348` by default. Select
`http://127.0.0.1:8348/v1` and model `codex-local` in an explicit compatible
provider binding whose process can reach the same loopback interface.

The endpoint runs one bounded, ephemeral CLI turn at a time. It returns text or
one declared function call, including measured CLI token counts. The application
executes its own tool and validation logic. Apply the application's disclosure
policy before dispatch. Use this endpoint only for development.
