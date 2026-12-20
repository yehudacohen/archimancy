# RFP: Typed Decision Inference

**Status:** Proposed beta specialization of `ML.model()` under the 2026-09-20 manifesto amendment. No provider, public package name or production role is accepted by this document alone.

## Purpose

Applications make many bounded semantic judgments: selecting a candidate source, classifying a taxonomy claim, comparing an observation with a versioned variant, and deciding whether evidence needs review. These are not text-generation tasks. `DecisionInference` names a proposed typed *shape* of an `ML.model()` invocation for a state plus named questions, not a new top-level application primitive or provider token; applications own the meanings of questions, candidate sets, admissible consequences and labels.

This surface specializes the accepted beta `ML.model()` logical model, artifact/provenance, online/batch and provider-binding machinery. Implement it by composition or a qualified typed profile of that machinery; a new top-level provider runtime requires proof that the existing contract cannot express variable questions/candidates and complete distributions. It complements `StructuredGeneration` and native TanStack AI agents. A generation provider is not required to invent prose and parse it back into a choice; a decision model is not asked to author a source, perform arithmetic, or grant authority.

## Typed invocation contract (API spelling remains subject to source review)

An invocation has a stable invocation ID, canonical digest of bounded input state, question-set and rubric versions, an exact candidate-set version, a provider binding, deadline and budget. Question types are `choice` over caller-supplied candidate IDs plus an explicit none/unknown option, `boolean` for a scoped proposition, and `score` over an ordered, versioned rubric. The response contains a complete distribution for each question, selected option where applicable, model/artifact/configuration and calibration versions, latency/usage, and a retained failure or uncertainty classification. Candidate IDs are data references, not model-created entities. The framework validates shape, range, finiteness, option completeness and input/result identity; it does not assert semantic correctness or calibrated truth.

The existing `ML.model<TInput, TOutput>()` infers both generic types from its
runtime ArkType `Type<T>` schemas (or another portable `SchemaInput<T>`). A
role-specific declaration can use a variable-length candidate array without
erasing the feature/result types. For example, this uses the **current**
declaration and call shape; decision-specific semantic validation and the local
open-model provider still need implementation:

```ts
const Candidate = type({ id: "string", evidenceDigest: "string" });
const Probability = type({ candidateId: "string", probability: "0 <= number <= 1" });
const SourceChoice = ML.model("source-choice.v1", {
  input: type({
    state: type({ query: "string", evidenceDigest: "string" }),
    logicalInvocationId: "string", stateDigest: "string", questionVersion: "string", candidateSetVersion: "string",
    candidates: Candidate.array(), // cardinality and uniqueness checked at admission
  }),
  output: type({
    logicalInvocationId: "string", stateDigest: "string", candidateSetVersion: "string", questionVersion: "string",
    probabilities: Probability.array(),
    noneProbability: "0 <= number <= 1", calibrationVersion: "string",
  }),
}, { capabilities: [ML.predict], requirements: { locality: "local" } });
const { output: distribution, receipt: modelReceipt } = await SourceChoice({
  state: { query, evidenceDigest }, logicalInvocationId, stateDigest, questionVersion,
  candidateSetVersion, candidates,
});
```

The `logicalInvocationId` above is caller-stable **input data** and an
output identity check, not the current ML runtime's invocation identity or
idempotency option. Today `SourceChoice(input, { timeoutMs? })` creates a fresh
internal `ml_<randomUUID>` on every call; only a successful call exposes that
attempt ID in `modelReceipt`, and thrown failures carry no retained attempt
receipt. Therefore this current-API example alone cannot implement retry or
failed-call custody. The required decision composition must add an owning-source
durable journal/managed-worker boundary with the following ordered behavior:

| Boundary | Required new source behavior, not supplied by current `ML.model()` |
| --- | --- |
| Before model call | Caller persists one `logicalInvocationId` with canonical input digest, question/rubric/candidate-set/model and concrete binding identities; atomically reserve or observe it. An identical retry observes the same record, while changed identity is rejected as a new invocation. |
| Attempt | One fenced reserved attempt invokes the existing `SourceChoice(input)` and correlates its fresh internal ML attempt ID to the stable logical ID. The proposed source extension must expose correlation even on timeout, cancellation and provider failure; putting the ID in schema input alone does not do this. |
| Success/failure | Validate the complete distribution and identity before atomically retaining output, ML receipt and decision validation receipt. Persist typed failure/timeout/invalid-output evidence as a terminal or explicitly uncertain attempt, including model/binding and input identities; no selected option or product admission follows an error. |
| Retry/recovery | Return a retained terminal result without another model call. A lost acknowledgement or nonterminal uncertain attempt is observed/reconciled or routed to review, **not** blindly re-executed. A changed model, rubric or candidate set requires a new logical ID. Product admission uses its own deterministic, idempotent operation and receipt after validated evidence. |

The durable journal and failure-correlation source API are proposals to be
designed, implemented and independently qualified in Archimancy; this table is
not executable code or a claim that the existing callable provides them.

For each call the decision composition must require exactly one finite [0,1] probability for each submitted candidate plus `noneProbability`, no extra IDs, and a sum of one within declared numeric tolerance. It checks returned versions and artifact/protocol identities against the admitted binding. Candidate order must not change identity; a changed set is a different version/invocation. A provider timeout/unavailable response, truncated or invalid distribution, identity mismatch, unsupported cardinality or calibration, and cancellation yield typed failure with retained evidence and **no selected/admitted option**. A decision caller may retry or route to review under an explicit policy; it cannot coerce failure to zero probability or a default match. A scoped proposition uses a named true/false/unknown distribution and a score uses explicit versioned bins; both follow the same envelope. Independent taxonomy memberships are separate scoped propositions, not one mutually exclusive choice distribution.

### Existing baseline and source work required

As of the proposal base, `@archimancy/ml` already has generic `ApplicationMLModel<TInput,TOutput>`, portable ArkType/JSON Schema input/output validation, the callable `{ output, receipt }` result, artifact identity and typed `ApplicationMLPredictionError` failures. Its managed-worker binding currently hydrates only the deterministic fixture provider; it does **not** yet host or connect a local open decision model. The core invocation generates a new internal ID for each call, returns a redacted success receipt, and does not itself retain a failed call or enforce caller-supplied logical idempotency. ArkType verifies element shape/range but not candidate-set completeness, uniqueness, normalization, calibration, provenance matching or role suitability. These are gaps, not properties already supplied by the example.

Implement a portable local-open-model provider binding, decision-specific admission/result validator, stable caller invocation and replay identity, retained success/failure evidence, and exact-model/calibration qualification in owning source before declaring this contract delivered. Reuse the existing `MLModel` token and `ML_OUTPUT_INVALID`/`ML_TIMEOUT`/`ML_PROVIDER_FAILED` envelope where the failure fits; define a versioned decision-specific classification for semantic distribution/identity mismatch if necessary rather than collapsing it into a successful prediction. The provider must serve the declared input/output schema on the actual managed worker, not merely in an external script. Product policy consumes the validated result and ML receipt, then records its own review/admission/effect receipt. Do not infer replay safety from the current random ML invocation ID.

The framework retains immutable decision-call evidence, including rejected and timed-out calls. Retrying one logical invocation cannot silently produce a second admitted effect. Re-evaluation against a changed model, candidate set or rubric is a new invocation and a new receipt. Applications implement deterministic policy for thresholds, abstention, review routing and promotion of evidence to an authoritative record. Relative `choice` probability is not equivalent to absolute match probability; an explicit none/unknown case and held-out calibration are required before automation.

Existing `ML.model()` implementation tokens and concrete provider bindings may select a qualified local open decision model or a separately authorized hosted service. They declare exact artifact digest, protocol, endpoint/credentials, trust boundary, model loading/health, supported question types, maximum context/options/batch, resource and data-egress limits. API shape compatibility alone does not qualify behavior. A provider with no authentication must remain behind a protected local transport. Do not silently download weights, send private source or customer state to a hosted endpoint, or fall back to a paid provider. Decider, Laya, Kev, Simple Jev, NanoJev and newer released models are research candidates; the initiative's dated model survey governs which exact versions enter role qualification. No moving alias is an accepted artifact.

## Consumer qualification

Deliver the public capability and a local open-model provider through the selected concrete binding, then consume its exact built artifact in an authorized application. The application supplies the bounded candidate set and typed question, retains distributions and uncertainty, and owns abstention, review and promotion policy. Model output is evidence; it cannot itself create authoritative domain identity, permissions or an external-effect receipt. Demonstrate correction, withdrawal, model unavailability, contradictory evidence and restart from the actual worker/container, not only a host-side script. Named source-to-product cases and their multi-service acceptance belong to the consumer integration program.

Before acceptance, freeze labelled held-out cases for each role: unseen classes, multiple valid label memberships, closely related candidates, no-match, changed labels, contradictory and hostile evidence, permission exclusions, and different candidate cardinalities/orderings. Report per-role precision/recall, calibration/Brier or reliability, abstention, latency/usage and consequential false admissions against a deterministic baseline and current generation route. Thresholds are role-specific and predeclared; an unsuitable provider remains unqualified for that role while the public capability can still be used for qualified roles. A vendor benchmark, schema-correct output or one passing example is not customer-journey evidence.

## Ownership and compatibility

Archimancy owns the typed invocation through the existing ML model/provider binding, health, receipts and generic conformance. The prior `rfp-v09-explainable-decisions.md` domain `decision()` investigation remains library-only; ordinary application functions and operation admission govern whether prediction evidence changes product state, with canonical permissions/effect receipts unchanged. Source-owning applications own source selection, evidence, source rights and admission. Product applications own their domain interpretation, product rights and review. The consumer integration program owns the exact multi-service campaign. Keep typed provider bindings authoritative under `rfp-v09-profiles-and-concrete-provider-bindings.md`. No domain-specific taxonomy or marketplace labels enter the public framework. Preserve existing `ML.model()`, `StructuredGeneration` and model endpoints; add the decision semantics without changing their behavior or pretending every inference endpoint supports decision distributions.

## References

- [TypeSafe System One/Jev](https://docs.typesafe.ai/introduction)
- [Kev source and model limits](https://github.com/jaredpalmer/kev)
- [Laya model card and limits](https://huggingface.co/convaiinnovations/laya)
- [Decider](https://github.com/Mapika/decider)
- [NanoJev](https://github.com/tianyucodings/nanojev)
- [Simple Jev](https://github.com/featherless-ai/simple-jev)
