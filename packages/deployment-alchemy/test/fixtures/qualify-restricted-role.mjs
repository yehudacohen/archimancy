import assert from 'node:assert/strict';
import { assertApplicationPostgresRestrictedRole as verify, createApplicationPostgresSql, createApplicationPostgresRoleObservationMethod } from '../../../runtime-postgres/dist/sql.js';
import { toRuntimeSchema } from '../../../sdk/dist/schema-runtime.js';
import { invokeApplicationAlchemyOperationalDeployment } from '../../../deployment-alchemy/dist/operational-deployment-method.js';
import { applicationAlchemyOperationalIdentity } from '../../../deployment-alchemy/dist/operational-identity.js';
import { withApplicationAlchemyOperationalLease } from '../../../deployment-alchemy/dist/deployment-lease.js';
import { admitApplicationAlchemyDeploymentTransition } from '../../../deployment-alchemy/dist/operational-deployment-admission.js';
import * as ConfigProvider from 'effect/ConfigProvider';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run only against a newly initialized, owned qualification database.
const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Explicit owned test port required');
const admin = createApplicationPostgresSql(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 1, connect_timeout: 5 });
let runtime;
try {
  await admin.unsafe('CREATE ROLE readiness_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT');
  runtime = createApplicationPostgresSql(`postgres://readiness_runtime@127.0.0.1:${port}/postgres`, { max: 1, connect_timeout: 5 });
  const expected = { database: 'postgres', role: 'readiness_runtime' };
  assert.deepEqual(await verify(runtime, expected), expected);
  const stateRoot = await mkdtemp(join(tmpdir(), 'restricted-role-receipts-'));
  try {
    const deployment = applicationAlchemyOperationalIdentity({ application: 'role-qualification', name: 'owned' });
    const planDigest = `sha256:${'1'.repeat(64)}`;
    const schema = (properties, required) => toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' },
      schema: { type: 'object', properties, required, additionalProperties: false } });
    const method = createApplicationPostgresRoleObservationMethod({ application: deployment.application, planDigest, ...expected,
      inputSchema: schema({ planDigest: { const: planDigest } }, ['planDigest']),
      resultSchema: schema({ planDigest: { const: planDigest }, database: { const: expected.database },
        role: { const: expected.role }, restrictedRole: { const: true }, observedAt: { type: 'string', format: 'date-time' },
      }, ['planDigest', 'database', 'role', 'restrictedRole', 'observedAt']),
    });
    const transition = await withApplicationAlchemyOperationalLease({ stateRoot }, deployment, lease =>
      admitApplicationAlchemyDeploymentTransition({ lease, authorize: async () => {}, request: {
        operation: 'apply', applicationArtifactDigest: planDigest, implementationPlanDigest: planDigest,
        physicalPlanDigest: planDigest, executionRequirementsDigest: planDigest,
      } }));
    let queries = 0;
    const options = { stateRoot, deployment, method, input: { planDigest }, expectedRevision: 0,
      provider: { unsafe: (...args) => { queries++; return runtime.unsafe(...args); } },
      configuration: ConfigProvider.fromUnknown({}),
      admission: { transitionId: transition.transitionId, implementationId: 'database.owned', operation: 'readiness', planDigest },
      authorizeAdmission: async request => { assert.equal(request.transitionId, transition.transitionId); },
      authorize: async request => { assert.equal(request.operationId, 'deployment.readiness'); },
    };
    const receipt = await invokeApplicationAlchemyOperationalDeployment(options);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.result.planDigest, planDigest);
    assert.equal(receipt.result.restrictedRole, true);
    await assert.rejects(() => invokeApplicationAlchemyOperationalDeployment({ ...options, expectedRevision: 2 }), /not invoked/);
    assert.equal(queries, 1);
  } finally { await rm(stateRoot, { recursive: true, force: true }); }
  // Explicit pg_catalog qualification must survive a caller-controlled search path.
  await admin.unsafe("CREATE FUNCTION public.current_database() RETURNS name LANGUAGE SQL AS 'SELECT ''foreign''::name'");
  await admin.unsafe("CREATE FUNCTION public.current_setting(text) RETURNS text LANGUAGE SQL AS 'SELECT ''on''::text'");
  await runtime.unsafe('SET search_path = public, pg_catalog');
  assert.deepEqual(await verify(runtime, expected), expected);
  await assert.rejects(() => verify(admin, { database: 'postgres', role: 'postgres' }), /could not be verified/);
  await assert.rejects(() => verify(runtime, { ...expected, database: 'foreign' }), /could not be verified/);
  for (const [enable, disable] of [['BYPASSRLS', 'NOBYPASSRLS'], ['CREATEDB', 'NOCREATEDB'], ['CREATEROLE', 'NOCREATEROLE'], ['INHERIT', 'NOINHERIT']]) {
    await admin.unsafe(`ALTER ROLE readiness_runtime ${enable}`);
    await assert.rejects(() => verify(runtime, expected), /could not be verified/);
    await admin.unsafe(`ALTER ROLE readiness_runtime ${disable}`);
  }
  await admin.unsafe('CREATE ROLE readiness_parent NOLOGIN');
  await admin.unsafe('GRANT readiness_parent TO readiness_runtime');
  await assert.rejects(() => verify(runtime, expected), /could not be verified/);
  await admin.unsafe('REVOKE readiness_parent FROM readiness_runtime');
  await runtime.unsafe('SET row_security = off');
  await assert.rejects(() => verify(runtime, expected), /could not be verified/);
  await runtime.unsafe('RESET row_security');
  await admin.unsafe('SET ROLE readiness_runtime');
  await assert.rejects(() => verify(admin, expected), /could not be verified/);
  await admin.unsafe('RESET ROLE');
  assert.deepEqual(await verify(runtime, expected), expected);
  process.stdout.write('Restricted role SQL qualification passed: retained method receipt/no replay, baseline, privileges, membership, row security, session identity and recovery.\n');
} catch {
  process.stderr.write('Restricted role SQL qualification failed; provider details withheld.\n');
  process.exitCode = 1;
} finally {
  await runtime?.end({ timeout: 5 });
  await admin.end({ timeout: 5 });
}
