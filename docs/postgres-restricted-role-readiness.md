# PostgreSQL restricted runtime identity

`assertApplicationPostgresRestrictedRole` is a preview integration helper exported
by `@archimancy/runtime-postgres/sql`. Pass the existing admitted SQL client and the
expected database and role. It uses one read-only catalog query and returns only
the verified database/role identity. It does not create or close clients, select
endpoints, read credentials, grant authority or change session settings.

The connected database, current user and session user must match. The role must
allow login while disabling superuser, RLS bypass, database/role creation,
replication and inheritance. Any direct role membership rejects, including
memberships that could allow `SET ROLE` despite `NOINHERIT`. Row security must be
enabled. Missing/ambiguous catalog data rejects; provider errors are replaced by
a fixed message without credential details. Caller mutation during the query
cannot change the expected identity.

The caller must bound connection/query lifetime using the existing client runtime
and check current authority around observation/disclosure. This check does not
prove which physical provider owns the endpoint, table ownership/ACLs, correct RLS
policies, schema migration, application readiness or deployment completion.

Run unit regressions with the repository's normal Node Vitest runtime. After
`build:packages`, run `bash scripts/qualify-restricted-postgres-role.sh` with local
PostgreSQL tools and Python available. It creates a fresh loopback-only temporary
cluster, checks the emitted adapter against actual role changes and membership,
then stops the cluster and removes its data. The fixture uses local trust for
controlled accounts: it qualifies SQL identity checks, not password authentication
or retained deployment migration. No existing database is used.

`createApplicationPostgresRoleObservationMethod` binds this query to an exact
physical contribution digest using the existing capability-effect protocol. Supply
normalized input/result schemas and the admitted runtime SQL client as the private
provider value. The input must contain only the exact `planDigest`; the result
contains that digest, database, role, `restrictedRole: true` and observation time.
Run it through the operational deployment method bridge with a retained
`readiness` operation slot and current `deployment.readiness` authority.

A prior successful observation is not proof of current database state. The method
does not supply a historical provider observer, retry or cancellation guarantee.
The coordinator must qualify observation freshness and all other readiness gates.
The maintained live fixture now belongs to deployment-alchemy and additionally
checks actual SQL invocation, retained transition/operation admission, success
receipt persistence and refusal to query again on replay. Its grants and plan
digest are controlled test inputs, not qualification of canonical CLI admission.
