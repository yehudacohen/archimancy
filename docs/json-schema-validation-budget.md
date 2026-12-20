# Structural JSON Schema validation work

Structural validation uses a supplier-owned relative work policy:

`maximumEvaluations = min(10,000,000, 16 × (valueNodes + schemaNodes))`.

Nodes count each JSON data location, including containers and primitives. Shared
objects at different locations count separately, as JSON serialization would;
ancestor cycles refuse. The factor is an allowance for ordinary schemas, not proof that all valid
reference-heavy schemas fit: definition nodes count once while each reference
can repeat their evaluation. The absolute ceiling limits evaluation count
independently of input size. These are framework policies, not a consumer
payload quota, environment fallback or caller-provided bypass.

An iterative sizing pass measures nodes and serialized UTF-8 bytes without making
a JSON-stringify copy or invoking ordinary accessor properties. It independently
limits measurement to ten million node/UTF-16-code-unit work units and data depth
128. Symbols, sparse arrays, accessors and non-JSON values refuse. Recursive
schema evaluation also stops at depth 512, before stack exhaustion. This is a JSON
data boundary, not a sandbox for Proxy traps or arbitrary JavaScript objects.
Schema measurement/support checks precede value sizing and validation.

`anyOf` stops at the first match and rejects explicitly incompatible types before
recursive evaluation; `oneOf` stops once it proves two matches. Sibling constraints
still apply. The old fixed 10,000-call budget spent about eight evaluations per
recursive JSON node and refused a valid shallow result near 1,350 nodes. Pruning
alone reduced that to about three evaluations/node but still refused near 3,300.
The relative policy replaces that fixed payload limit: ordinary 100,000-element
recursive JSON and the neutral 6,751-node published-field probe now validate.
Overlapping schemas that repeatedly revalidate the same input can still exhaust
relative work and refuse, even when a full unbounded evaluation would accept.

Exhaustion returns `SCHEMA_VALIDATION_BUDGET_EXHAUSTED` and the first affected path.
`error.context.schemaValidation` is a typed, value-free observation. Completed
sizing reports exact measured `valueNodes`, `valueBytes`, `schemaNodes`, evaluation
count/ceiling and reason. A sizing refusal reports only explicitly incomplete
observations, phase and safety limits. Validation-budget messages include numeric
counts so the released c9c3cfda model-command Error wrappers retain measurements
in text. That released tuple does not forward structured SDK code/context; the
unreleased model-boundary source section below describes its successor.
No live payload size is inferred from a neutral fixture or error envelope.

Runtime JSON Schema accepts object-valued `if`, `then` and `else`. The predicate
and its selected branch share the same evaluation budget. The unselected
branch is checked for supported schema syntax and is never evaluated against
the input. Missing branches impose no constraint, and conditional keywords
do not cross subschema boundaries. Kubernetes CRD OpenAPI emission keeps its
existing structural subset.

Exhaustion stays sticky through references, unions, intersections, conditionals and `not`.
It cannot become a successful negation or an ordinary `SCHEMA_INVALID` mismatch.
Invalid data retains `SCHEMA_INVALID` and its path. Empty schemas and untyped
object/numeric keywords accept null, as JSON Schema requires. Whole-union enum
constraints survive nullable-union normalization. Existing explicit OpenAPI
`nullable:true` compatibility behavior remains unchanged.

The unreleased source successor separately accounts for expensive keyword work:

`maximumKeywordWork = min(4,000,000, 16 × (valueNodes + schemaNodes + valueBytes + schemaBytes))`.

These supplier policy units estimate traversal, string copying/comparison and
regex operand work. Enum and uniqueness use per-validation canonical JSON keys
instead of unmetered `JSON.stringify` copies. Object key order does not affect
equality; arrays retain order and numeric zero equals negative zero. Key sorting,
key construction, repeated comparisons and Set hashing are charged before those
operations. Only requested object keys are cached, privately for that validation;
there is no cross-call cache over mutable input. String lengths count code points
without spread copies. Formats charge input length. Regex matching charges
`(pattern UTF-16 length + 1) × (value UTF-16 length + 1)` and caches compiled patterns
within the validation. A large operand product can refuse a valid cheap pattern.
Repeated large enums/uniqueness can likewise refuse valid data at the work limit.
This is an admitted-work policy, not a promise to accept every valid schema.

An exhausted keyword allowance returns the same closed budget code with
`reason: keyword-work`, `keywordWork` and `maximumKeywordWork`, without payloads.
The reported work counter saturates at maximum + 1 on the first denied charge;
it reports refusal, not actual CPU instructions or work that was performed. The
refusal stays sticky through `not`, `anyOf` and later branches. Enum and pattern
mismatch messages no longer copy the full schema's values/pattern into errors.

This is **not a total CPU bound or request deadline**. JavaScript regex compilation
and backtracking, schema support traversal/spread copies, reference lookup,
object reflection/Proxy traps and native builtins remain outside an instruction
meter. In particular, regex operand charging does not make catastrophic regex
backtracking safe or cancellable. Support diagnostics still compile patterns
before value validation. Engine isolation or a separately qualified regex policy
is needed to close that residual risk; P2-A is only partly addressed by this
source change. The recursive evaluation ceiling remains ten million and keyword
work has its independent four-million ceiling. Transport body limits and timeout
caveats below still apply. Released042ff638 does not contain keyword accounting.

## Artifact semantic freshness (released v3 and source successor)

The released042ff638 compatibility marker is `archimancy.jsonSchemaCallable/v3`.
Unreleased source uses a content-addressed v4 successor, described in
`query-schema-artifact-compatibility.md`. Current
Vite publication stamps it into the existing web manifest, and the native source
snapshot requires it for every captured web host, even with no query nodes.
Current compiler bundle publication records `runtimeSchemaValidationProtocol`;
the shared digest/inventory reader requires it before accessing generated JS
entries, including reactive query/command, workflow, processor, lakehouse, agent,
HTTP, MCP, job and operator dispatcher families. Standalone host readers check it
too. Empty bundles without executable entries remain compatible. Missing/v2/future
markers refuse with a closed code before executable parsing or native lowering.
The protocol participates in the native source identity.

This is a compiler compatibility claim bound to the existing digest-verified
inventory, not callable, lease or execution authority. An editable label alone
cannot prove arbitrary opaque JavaScript contains a particular implementation.
Normal maintained publication and exact-cohort captured/generated rebuilds remain
required, followed by the real embedded-validator behavioral intake. No JS text
scan, fabricated constructor origin, caller-provided plan or environment bypass
is added. The c9c3cfda prerelease still carries v2; these source changes do not
retroactively repair its artifacts. Real rebuilt Worker/native qualification of
the content-addressed source successor is still pending.

## Request entry points and residual CPU scope

| Entry point | Existing admission bound | Limitation |
| --- | --- | --- |
| Generated HTTP server (`application-http`) | Streamed bytes checked against selected `maxRequestBodyBytes`, default1MiB | Raising the bound increases the validation envelope; it is not a CPU timer. |
| Application Hono server bundle | Content-length and streamed byte checks against `ARCHIMANCY_HTTP_MAX_BODY_BYTES`, default1MiB | This protects that enclosing server, not every standalone Fetch invocation. |
| Native reactive query receiver | Explicit authored read-POST body path caps streamed input at1MiB | Other body paths currently concatenate without a local cap; not globally qualified. |
| Standalone generated Fetch gateway | Consumes `Request.json()` in several operation paths | Requires an enclosing bounded transport; the standalone handler does not enforce its own cap. |
| Workflow/model/provider input | No universal HTTP body boundary | Input can originate from durable results/provider callbacks; do not infer an HTTP bound. |

Request aborts/timeouts bound cooperative I/O; they cannot interrupt synchronous
JavaScript schema execution. Even a small body can trigger an expensive regex or
repeated comparison. These audited entry points now carry source comments naming
that distinction. No stronger total-work/CPU guarantee or new body policy is
introduced here. P2-A remains a stable-release gate for total CPU/regex execution. The source
successor charges enum/uniqueness copying and comparisons plus regex operands;
it does not qualify all paths as safe under synchronous adversarial work.

Model message wrappers preserve the closed SDK schema code and an immutable,
scalar-only `context.schemaValidation` snapshot on their thrown Error. Ordinary
error message prefixes remain unchanged. Full sizing and explicitly incomplete
sizing stay distinct. Extra context, payload objects and accessor properties
are not forwarded. This is a native diagnostic boundary, not a guarantee that
a provider SDK or remote workflow error serializer preserves those fields.

## Application wrapper propagation (unreleased source successor)

The SDK error code and bounded scalar work observation now pass through query
input/output, reactive payload partitioning, deterministic/HTTP structured
generation output, installation runtime/client input, portable trusted context,
managed status update, ClickHouse row validation and task-query input/output
wrappers when the SDK supplies those observations. The public installation
builder accepts genuine ArkType declarations; its direct negative control proves
the ordinary closed mismatch code and no transport effect, not a JSON-budget
observation through that authoring API. Generated callable JSON-Schema errors retain this same observation
through the process-local nominal query-prefix map. Ordinary ArkType failures
and unrelated callback exceptions keep their existing behavior. No caller label
or error-name match creates a nominal failure.

The failure helper copies only closed codes and safe numeric observation fields,
using own data descriptors; full versus incomplete sizing remains explicit. It
does not copy arbitrary SDK context, payloads or a cause chain. Existing messages
and prefixes stay intact. This adds no schema acceptance, authorization,
transport, commit or retry algorithm. Existing downstream policies may classify
the now-visible closed codes; remote propagation remains unqualified.

This source coverage is not end-to-end transport qualification. Managed-model
orchestration can still record a terminal error string; provider SDKs, workflow
engines and remote error encoders can omit local Error properties. Rebuild
embedded artifacts to consume these diagnostics; older v3 artifacts can retain
the previously documented flattened errors. No native live input, PostgreSQL,
ClickHouse server or original payload is exercised by inert-port source tests.
