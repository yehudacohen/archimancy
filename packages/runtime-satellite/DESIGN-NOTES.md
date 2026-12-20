# runtime-satellite: design notes

Design notes for remote satellite programs (sections 2.4, 3.1-3.3, 3.6, 3.7, 8.1). Citations are file names.

## What runs a satellite today

One process. Pieces load only when the satellite uses them (`compose.ts`, dynamic imports):

| Uses | Store | Pieces |
|---|---|---|
| no models, processors, jobs or schedules (events or not) | none | executor only; pulled cursors live on the hub |
| models | PGlite (`pglite-store.ts`) | operations under the fixed install context, outbox relay |
| local processors | PGlite | the framework processor runner in-process |
| jobs | PGlite | durable job runtime over the PostgreSQL job store on the same `sql` |
| fixed schedules | PGlite | deterministic runtime, PostgreSQL state authority and occurrence admission on the same `sql` |

There is no file-log store: emitting needs an operation with a record model, so a satellite that emits always has
PGlite (design 3.1). A compiled binary embeds the release's prepared database (`pgliteSatelliteSeed`), so a new data
directory never runs initdb. Before the store opens, an interrupted data restore is reversed
(`recoverSatelliteDataDirectory`). The runtime runs operations from the satellite application as declared and never
materializes a deployment composition.

The generated binary's main is `install-main.ts` (`satelliteMain`, called from the compiler's satellite build): it
enrolls on first start, signs every hub request, and runs relay, pulls, local processors and schedules.

## Platform measurements (P1 spikes, 2026-12-06; spike code removed, kept in git history at `1d38f2ae1`)

- PGlite in `bun build --compile`: works only with its files embedded (`with { type: "file" }`) and passed as
  `pgliteWasmModule`, `initdbWasmModule` and `fsBundle`; a wrong option name is ignored and the process hangs. +16.9 MB
  binary (+5.7 MB gzipped); first start (initdb) 3.6 s and 1.18 GB peak RSS, later starts ~0.5 s; ~350 MB idle RSS (the
  128 MB `initialMemory` floor), above the design's 150 MB target. The build-time seed removes the initdb start.
- PGlite as outbox: fine with one in-process owner (two pollers drained 10,000 rows without duplicates). Over
  `pglite-socket`, LISTEN delivers nothing and SKIP LOCKED does not give concurrency; the socket is for tooling only.
- `usb` 3.x and `serialport` 13 load under Bun; a compiled binary needs their native loaders imported by resolved path
  (plain `--compile` breaks serialport). Cross-compiles embed only the host's `usb` native package.
- `@napi-rs/keyring` works headless in plain and compiled Bun on macOS (+0.5 MB, get 2-3 ms).
- PGlite in an iOS web view (parked): runs on IndexedDB from a seed, but under the `file://` page the app bundle's
  PGlite files cannot be loaded (module import, fetch and XHR are refused). Open.
- `tuf-js` 4.1.0 loads `make-fetch-happen` at module load even with our own fetcher: about 0.86 MB and 90 ms of start.
  The fix belongs upstream in tuf-js.

## Seams used (no framework code copied)

- **Store:** `ApplicationPostgresSql` over PGlite (`pglite-sql.ts`), postgres-js row parity. PGlite has no typed JSON
  parameter, so JSONB parameters carry `::jsonb`.
- **Model operations:** the generated command binding with a provider-owned transaction (`kernel.ts`). Every operation
  runs under the install's one trusted context (scope, `satellite`, `install`), digested with the secret from the
  install's credential store; local principals ride in the reserved principal key, which the digest skips.
- **Processors, jobs, schedules, migrations:** the framework's PostgreSQL stores and runtimes on the store's `sql`;
  migrations are the compiler's ordered steps (`localApplicationMigrationSteps`).
- **Relay (3.6.2, `relay.ts`):** outbox in `sequence` order, batches of at most 500 events whose whole serialized
  request fits the hub's 1 MiB body cap; an event no batch can carry is rejected locally (`oversized`). Local-only
  events are marked without leaving; idle sends a heartbeat. The pass stops at the first `retry`.
- **Pulls (3.6.3, `pull.ts`):** each lease is acknowledged as its handler completes; unsettled leases are heartbeated at
  half their length, and a lease the hub reports lost aborts its handler (or is skipped).
- **Fake hub (`testing.ts`):** the relay route's rules in memory, for satellite-side tests.

## Hub side

- **Relay route (`hub-relay.ts`):** per-install batch lease; each event answers once: by digest if known, `retry` for an
  unknown contract or load shedding, grant/size/schema refusals as payload-free rejected receipts (in either lane), the
  quarantine lane for a revoked install, then the `relay` operation; the arrival row is written before the answer.
- **Delivery (`hub-delivery.ts`):** competing-consumer leases fenced by epoch, a cursor per install, the processor
  dead-letter table. A throwing predicate withholds the event from that install and is dead-lettered; reopening pages
  past rows the install can't take; pruning holds the floor at 0 for an active install that hasn't pulled.
- **Server (`hub-server.ts`):** relay, call, pull, acknowledge, nonces, renewal and the device-flow routes; bodies are
  read under a byte cap.

## Install identity

- **Admission:** `install-request.ts` is the contract; `install-admission.ts` the verifier: a compact JWS install
  certificate (EdDSA, 24 hours; not X.509), an RFC 9421 request signature, the enrolled key's thumbprint
  (`archimancy_satellite_installs.key_thumbprint`), then a single-use hub nonce (`archimancy_satellite_nonces`).
- **Enrollment (`install-enrollment.ts`):** the identity package's device grant (RFC 8628) bound to the installer's key;
  approval is bounded by the approver's scope, the declared releases, the operator's role, labels and time zones. An
  approval that loses the race for a code revokes the install it registered.
- **Renewal:** re-reads the install and the operator's role. The channel renews when a third of the certificate's life
  is left, and before the next request when the certificate claims another release than the running one; the hub
  checks it declares that release, records it on the install and issues the certificate for it.
- **CredentialStore (`credentials.ts`):** OS keychain or a 0600 file store.
- **Local identity (`local-identity.ts`):** hub-hashed argon2id PINs sync down; each attempt is counted before it is
  checked; 5 wrong lock the account until a new PIN version syncs.
- **LAN (`lan-certificate.ts`, `lan-exposure.ts`):** the LAN certificate's CSR and obtain loop (pkijs); loopback HTTP
  always, HTTPS on the LAN only when declared, opted in and certified. Every listener answers only its own names in
  `Host` (421), and refuses an unsafe method whose `Origin` is not the listener's own origin: scheme, name and port
  (403).

## Releases, updates and migration safety

- `release-repository.ts` writes TUF metadata, artifacts, SBOM and provenance (pipeline-only keys);
  `release-channel.ts` verifies with `tuf-js`; `release-catalog.ts` lists and signs downloads on the hub;
  `release-updater.ts` stages, swaps, rolls back a failed start and honours signed rollback instructions.
- `data-snapshots.ts` snapshots the closed PGlite directory before an upgrade, restores it after a failed start, and
  for a signed rollback exports the newer rows and imports them into the restored snapshot (`row-replay.ts`: each
  imported table ends up holding exactly the exported rows; identity sequences move past them).
- Devices: `@archimancy/devices` provides the device tokens and their host piece; the runtime starts it when the build
  bundles a device operation.

## No production caller yet

These are built and tested but nothing outside tests wires them:

- the hub server (`createSatelliteHubServer`) in a generated hub worker;
- the updater with snapshots and the release channel (the supervisor);
- the LAN certificate obtain loop and `serveSatelliteHttp`;
- the local identity provider and its account sync (its tables come from `satelliteLocalAccountPostgresSchemaStatements`,
  which no framework migration applies yet).

## Not built yet

- Releases: root key rotation, staged rollout, signed installers, the N-2 plan check, and the
  `application.satellite(name).releases` handle wiring.
- Actors on PGlite; dynamic schedules (fixed schedules only).
- The router's local password accounts and customer OIDC, and the LAN DNS-01 issuer.

## Open

- A release update writes the install row directly (`hub-installs.ts`, `updateRelease`), without an operation receipt:
  a receipted operation needs a record table in the compiler's framework migration.
- The satellite scope kind `store` (with `workspace`) is the `@archimancy/archimancy` satellite scope API; a neutral name
  needs a change there and in the compiler.
- The nonce table DDL is duplicated in the compiler's `application-satellites/hub-schema.ts`; a test there keeps them
  equal.
- The kernel's own client and generated processor workers still open their own database client (G20), one shared
  gateway-to-kernel bridge (G21), and streams admit only Postgres bindings (G5).

## Deliberate choices

- Local sequence is `archimancy_event_outbox.sequence` (it also orders withheld rows).
- The hub must answer in batch order; the tether refuses any other response shape.
