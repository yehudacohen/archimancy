# Packed local PostgreSQL entrypoint qualification

Copy `qualify-local-postgres-entrypoints.mjs` into an empty consumer installed from the exact packed framework cohort, then run it with the maintained Bun (`bun --no-env-file qualify-local-postgres-entrypoints.mjs`) or supported Node runtime. Resolve all framework dependencies to the same content-addressed package cohort; verify installed archive bytes and preserve the package/source hashes with the receipt.

This fixture imports the public application-authoring entrypoint and the two focused deployment integration entrypoints. It authors one shared local PostgreSQL implementation and proves its canonical identity can reach native physical planning. It also checks that the existing PostgreSQL constructor remains distinct.

The context, image digest, port and private file references are synthetic pure-planning inputs. No files are read for credential resolution, and no Docker resources, database connections or listeners are started. The supplied test contributor only returns the prebuilt native plan; it does not replace or qualify the maintained CLI contributor's configuration/provenance checks. Those checks have supplier vertical tests in `packages/cli/test/application-local-postgres-contributor.vertical.test.ts`.

This is package-boundary evidence, not installation-to-running-application, real deployment, retained migration, runtime role/endpoint admission, or final CLI qualification. Those remain required by the application-authoring stabilization goal.
