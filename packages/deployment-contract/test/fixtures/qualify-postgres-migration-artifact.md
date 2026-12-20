# Installed migration artifact contract qualification

Copy the adjacent `.mjs` file unchanged into an empty consumer of the exact reviewed
`@archimancy/deployment-contract` archive and its matching framework dependencies.
Verify installed files against the archive set, then run it with Node and pinned
Bun using `--no-env-file`.

This verifies public contract exports, canonical full-record hashing and invalid
execution-policy/digest rejection. The synthetic record does not qualify compiler
emission, source history, psql execution, authority, recovery or retained migration.
Those require the compiler and concrete-provider campaigns described in
`docs/provider-native-migration-artifact-proposal.md`.
