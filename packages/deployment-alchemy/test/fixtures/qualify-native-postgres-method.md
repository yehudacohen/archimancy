# Native PostgreSQL operational method qualification

This opt-in fixture creates one newly owned PostgreSQL container and volume in
OrbStack. It calls the real native deployment method through the operational
wrapper, then checks restricted SQL separately from the applied-transaction result.
It requires Docker access, Bun 1.3.13, built packages and an explicitly qualified
PostgreSQL image digest. Use an exact installed package cohort with the reviewed
Alchemy Docker repair; the unmodified public beta.74 package is insufficient for
this campaign.

```sh
bun --no-env-file packages/deployment-alchemy/test/fixtures/qualify-native-postgres-method.mjs \
  --context=orbstack \
  --image=postgres@sha256:<qualified-image-digest>
```

The fixture changes to a fresh private temporary directory and passes an explicit
empty configuration provider. Redirect process output to a private mode-0600 log;
never publish raw provider diagnostics. It prints only the private receipt path
and a fixed completion message. In a packed consumer, map the relative `dist`
imports to the corresponding installed package files and record both fixture
hashes; do not edit installed libraries or introduce source aliases.

The campaign verifies denied authority, changed-input rejection, exactly one
provider-method invocation, durable success across lease reacquisition, duplicate
refusal with unchanged receipts, restricted transactions and row-level security,
and absence of credential bytes in operational state. Cleanup acquires the same
operational identity and destroys stage `resources`, checks volume retention,
then explicitly disposes this newly created volume and checks resource absence.

On failure it preserves the first logical identity, state, credentials and any
resources. There is no retry or resume flag. An uncertain result must not be
replaced with another logical ID. This fixture does not prove original-state
migration, canonical CLI assembly, provider observation or safe retries.

Before any invocation, the fixture exclusively creates mode-0600 `intent.json`
with the original deployment identity and exact admission request, physical contribution, plan digest,
input, revision, stage and artifact references. It rejects credential bytes before
writing and records the intent SHA-256 in the receipt. The intent also identifies
the executed fixture bytes. A failure preserves this evidence; it does not authorize
retry, adoption or migration. This records intent before dispatch, but does not
prove crash recovery or provider observation.

The current campaign uses retained admission rather than a caller-created effect
identity. The current authority callback matches the complete transition request,
including input digest and principal. The framework persists its effect identity
under that admission before dispatch; the fixture recovers it under a new lease
and verifies its receipt history. Changed plan/input digests conflict in the same
admission slot, and duplicate invocation cannot produce another provider call.
The pre-dispatch intent is version 2 and deliberately contains no invented effect
identity. Framework records are required to recover that identity after uncertainty.
