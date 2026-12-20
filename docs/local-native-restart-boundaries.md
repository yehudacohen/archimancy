# Native Local warm recovery and clean-stop restart boundaries

Warm recovery re-applies the same admitted root under its still-open claim. It preserves the native PostgreSQL container IDs, mounted capacity images, selected credentials and source generation (local-postgres-fenced-execution.ts:673-690). Recovery increments process-session generation; it does not change migration resource IDs or configuration digests. Whether an unchanged Alchemy Local migration resource re-enters on dependency recovery still needs a real configured-root regression. Do not infer a fresh-only v6 replay failure solely from the API record being Ready, and do not relax fresh authority without that evidence.

After a clean Local stop, open a new controller with the same application, profile, operation ID, state root, and private artifacts. Select `environment: 'retained'` and call `startApplication()`. The controller checks the compiler-selected provider declarations and acquires the released stop epoch. The same Alchemy root recreates the runtime containers and workers.

Reopen checks the original retained volume identities, detached backing images, and credentials before provider effects. PostgreSQL requires an existing data directory and verifies the migration ledger or existing framework tables. Local S3 starts without bucket initialization and checks the original bucket.

Managed JetStream requires `streamRetentionPolicy: 'retain'`. Clean stop preserves the selected durable consumers with their stream, and reopen checks their recorded creation identity and policy without creating or updating either. Hatchet uses its retained operational database and completed bootstrap files. The workflow authority verifies the exact state bytes recorded after its process joined.

Reopen requires source-issued clean-stop evidence for every selected provider. Historical records remain readable. An interrupted activation or changed retained resource leaves a refused frontier.
