# Gateway request byte limits

The preview `@archimancy/runtime/http-body` subpath owns only bounded UTF-8 Web
Request reading and a captured bounded byte view. It is extracted from the maintained application gateway reader,
with no dependency, network, provider, configuration or credential loading.
It returns original decoded text without parsing or reserializing JSON. The
application gateway keeps its strict JSON syntax/depth/duplicate-name policy;
agent and Kubernetes gateways keep their own existing JSON/envelope policies.

The AI runtime imports only this focused reader, under a file- and named-import
boundary exception. The Kubernetes server permits only that reader and the
budget assertion, in separate one-symbol imports matching the existing policy.
Neither file has a broad module allowance; removing its named exception closes
the path. Both remain independent of the runtime umbrella and application
authoring surface. The package export, workspace type path and source-test alias
must agree. Compatible runtime and caller artifacts must be adopted together;
source aliases are test resolution, not an installed deployment workaround.

Every configured budget is a positive safe integer. Raw bytes count across
chunks before decoding or retention. A declared oversized length can refuse
without reading, while missing or smaller hints cannot disable counting. The
first crossing chunk stops consumption and initiates best-effort cancellation
without waiting for a source's cancellation promise. Invalid UTF-8 refuses
instead of replacement-decoding a different request. Abort interrupts a pending
read, removes its listener and releases its reader lock without exposing the
possibly private reason. Header-only refusal does not promise transport drain.

| Owning boundary | Overflow | Invalid body/encoding or JSON |
| --- | --- | --- |
| Application signal gateway | `payload_too_large`, 413 | `invalid_json`, 400 |
| Private Job controller | `request_too_large`, 413 | `invalid_json`, 400 |
| Agent gateway | `request_too_large`, 413 | `invalid_request`, 400 |
| Kubernetes gateway | `request_too_large`, 413 | `invalid_json`, 400 |

Valid but malformed envelope diagnostics remain caller-owned. Authentication,
authorization, admission signing, exact references, current rights and provider
operations remain in their existing order. In particular, the agent forwards
the decoded source text, preserving whitespace and JSON escapes; it does not
replace that body with a serialization of the parsed object. Body-based agent
authentication receives a Request reconstructed from captured original bytes,
including any original BOM, only after the bounded read. It does not tee the
unbounded incoming stream with an early clone. Byte capture copies producer
buffers before decoding; neither the byte view nor decoded text is authority.

This reader does not grant admission, impose an overall request deadline, or
bound a chunk/buffer already allocated upstream. Transport deadlines and
connection disposal remain transport-owned. The preview's neutral stream and
injected-client controls do not qualify a listener, real Kubernetes/AI provider,
installed caller, customer journey or serving latency. Public inventory
regeneration, semantic package types and exact artifact adoption are separate
qualification work, not inferred from source tests.
