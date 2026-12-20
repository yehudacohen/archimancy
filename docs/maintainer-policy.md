# Maintainer Policy

## Development feedback before durable acceptance

The development loop starts with a plausible maintained-source candidate in a
real consuming application. Use the simplest supported development build/install
or compatible artifact with truthful source, dependency and artifact identities.
Reach application Ready, make one real warm edit and verify its changed response,
then measure representative automatic save-to-response. Report cold startup,
priming, watcher delay and repeated-sample scope separately where applicable.

Treat the initial application run as a test. Preserve its first failed phase and
actual outcome, repair the owning source and rerun that application path. Supplier
component passes, prospective review acceptance and a successful package command
cannot substitute for the changed application response.

Do not automatically put neutral component campaigns, repeated custom execution
capsules, whole-cohort double packs, broad suites or unrelated packaging ahead of
first safe application feedback. Run them when a concrete correctness, safety,
compatibility or release requirement justifies them. Reuse unchanged evidence and
compatible artifacts. Once a meaningful candidate works, batch independent review,
focused regressions, broader qualification and recovery before declaring durable
acceptance or release. Necessary safety checks/review still precede genuinely risky
or irreversible effects.

Production provenance, supported dependency resolution, compiler-unit ownership
and currentness, application admission/Ready, selected provider authority, privacy,
credential delivery, effect/publication fences, atomic host claims and genuine
native retirement remain mandatory. This sequence authorizes neither a source
alias nor an installed patch, fabricated pass, unsafe reset/reap, foreign signal
or host restart. A blocked physical transition does not bar independent source work.

The acceptance rules below describe complete public promises and durable receive;
they are not a requirement to finish all release qualification before trying a
safe development candidate in its real consumer.

## Public API Acceptance Rule

Every new public API promise must include:

- implementation
- tests covering success and failure behavior
- docs explaining supported and unsupported semantics
- compatibility notes when generated artifacts, manifests, runtime ABI, or host imports are affected
- release-note coverage

Throwing placeholders are not acceptable public APIs unless the throw is the documented fail-closed behavior for a specific unsupported input.

## v0.1 Change Policy

Before `v1.0`, TypeScript authoring APIs and generated manifests may change.

Runtime and bundle compatibility must remain explicit through:

- operator manifest apiVersion
- handler ABI version
- runtime version requirement
- declared host imports
- generated runtime contract digests

Unsupported combinations must fail closed.

## Review Checklist

For public API changes, reviewers should ask:

- Does this broaden v0.1 scope?
- Does unsupported behavior fail closed?
- Are generated artifacts still inspectable?
- Does TypeKro behavior remain adapter-local?
- Are docs and release notes updated?
- Are tests user-recognizable rather than only implementation-specific?

## Roadmap Discipline

When work lands, update `BACKLOG.md` in the same change. Roadmap tags should reflect current implementation reality, not aspiration.
