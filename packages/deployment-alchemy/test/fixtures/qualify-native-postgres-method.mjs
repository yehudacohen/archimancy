import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Stack } from 'alchemy/Stack';
import { destroy } from 'alchemy/Destroy';
import { providers } from 'alchemy/Docker/Providers';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Redacted from 'effect/Redacted';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { toRuntimeSchema } from '../../../sdk/dist/schema-runtime.js';
import { createApplicationLocalPostgresDeploymentMethod } from '../../dist/local-postgres-deployment-method.js';
import { invokeApplicationAlchemyOperationalDeployment } from '../../dist/operational-deployment-method.js';
import { applicationLocalPostgresResourcePlan, applicationLocalPostgresResourcesFromPlan } from '../../dist/local-postgres-resources.js';
import { createApplicationLocalPostgresArtifacts } from '../../dist/local-postgres-artifacts.js';
import { applicationLocalPostgresRuntimeConnection } from '../../dist/local-postgres-connection.js';
import { createApplicationPostgresSql } from '../../../runtime-postgres/dist/sql.js';
import { admitApplicationAlchemyDeploymentOperation } from '../../dist/operational-deployment-admission.js';
import { applicationAlchemyOperationalIdentity } from '../../dist/operational-identity.js';
import { applicationAlchemyOperationalState } from '../../dist/operational-state.js';
import { withApplicationAlchemyOperationalLease } from '../../dist/deployment-lease.js';
import { readApplicationAlchemyOperationalEffectReceipts } from '../../dist/operational-effect-receipts.js';
import { runApplicationAlchemyEffect } from '../../dist/runtime.js';

// No resume or replacement identity after uncertainty: preserve the first attempt.
const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/u, '').split(/=(.*)/su).slice(0, 2)));
assert.match(args.context ?? '', /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u);
assert.match(args.image ?? '', /^postgres@sha256:[a-f0-9]{64}$/u);
const root = await mkdtemp(join(tmpdir(), 'archimancy-native-method-'));
process.chdir(root);
const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
const containerName = `archimancy-method-pg-${suffix}`;
const volumeName = `${containerName}-data`;
const exec = promisify(execFile);
const docker = async argv => (await exec('docker', ['--context', args.context, ...argv], { timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
const receipt = { status: 'prepared', root, context: args.context, image: args.image, containerName, volumeName, checks: {} };
const save = () => writeFile(join(root, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
await save();
console.log(`Receipt: ${join(root, 'receipt.json')}`);
let reservation;
let providerCalls = 0;
try {
  const artifactDirectory = join(root, 'postgres-artifacts');
  const artifacts = await createApplicationLocalPostgresArtifacts(artifactDirectory);
  const credentials = await Promise.all([artifacts.credentialFile, artifacts.runtimeBootstrap.credentialFile].map(file => readFile(file)));
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    port = 20000 + Math.floor(Math.random() * 10000);
    const server = createServer();
    if (await new Promise(resolve => { server.once('error', () => resolve(false)); server.listen(port, '127.0.0.1', () => resolve(true)); })) {
      reservation = server; break;
    }
  }
  assert.ok(reservation, 'No owned fixture port available');
  const contribution = applicationLocalPostgresResourcePlan({
    implementationId: 'database.primary', context: args.context, containerName, volumeName,
    image: args.image, port, maxConnections: 240, credentialFile: artifacts.credentialFile,
    runtimeBootstrap: artifacts.runtimeBootstrap,
  });
  const planDigest = digestApplicationDeploymentValue(contribution);
  const schema = properties => toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  } });
  const application = 'native-method-qualification';
  const { method } = createApplicationLocalPostgresDeploymentMethod({
    application, contribution,
    inputSchema: schema({ planDigest: { type: 'string', enum: [planDigest] } }),
    resultSchema: schema({ planDigest: { type: 'string', enum: [planDigest] }, transaction: { type: 'string', enum: ['applied'] } }),
  });
  // Count entry to the actual method, retaining its contract and behavior.
  const counted = { ...method, invoke(...parameters) { providerCalls++; return method.invoke(...parameters); } };
  const deployment = applicationAlchemyOperationalIdentity({ application, name: suffix });
  const admission = { transitionId: `original-transition-${suffix}`, implementationId: 'database.primary',
    operation: 'apply', planDigest, causalPrincipalId: 'controlled-operator' };
  const input = { planDigest };
  const inputDigest = digestApplicationDeploymentValue(input);
  const expectedAdmission = { ...admission, deployment, effect: method.effect.identity,
    operationId: 'deployment.apply', inputDigest };
  let identity;
  const grants = new Set();
  const authorizeAdmission = async request => {
    assert.deepEqual(request, expectedAdmission);
    if (!grants.has(request.operationId)) throw new Error('Controlled admission authority denied');
  };
  const authorize = async request => {
    assert.equal(request.operationId, 'deployment.apply');
    assert.equal(request.identity.scope, deployment.key);
    assert.deepEqual(request.identity.effect, method.effect.identity);
    assert.equal(request.identity.causalExecutionId, admission.transitionId);
    assert.equal(request.identity.causalPrincipalId, admission.causalPrincipalId);
    if (identity) assert.deepEqual(request.identity, identity);
    else identity = structuredClone(request.identity);
    if (!grants.has(request.operationId)) throw new Error('Controlled effect authority denied');
  };
  const configuration = ConfigProvider.fromUnknown({});
  const options = { deployment, stateRoot: root, method: counted, provider: undefined, admission,
    input, expectedRevision: 0, configuration, authorize, authorizeAdmission };
  // Persist the original intent before any invocation can reach a provider.
  // References are private recovery evidence, never authority to retry/adopt.
  const intent = {
    version: 2, deployment, admission: expectedAdmission, contribution, planDigest, input: options.input,
    expectedRevision: options.expectedRevision, stage: 'resources',
    artifactDirectory, artifactReferences: artifacts,
    fixtureSha256: createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex'),
  };
  const intentBytes = Buffer.from(`${JSON.stringify(intent, null, 2)}\n`);
  for (const credential of credentials) {
    assert.ok(!intentBytes.includes(credential), 'Credential entered intent artifact');
  }
  const intentFile = 'intent.json';
  await writeFile(join(root, intentFile), intentBytes, { mode: 0o600, flag: 'wx' });
  receipt.intent = { file: intentFile, sha256: createHash('sha256').update(intentBytes).digest('hex') };
  receipt.checks.originalIntentPersistedBeforeInvocation = true;
  await save();
  await assert.rejects(() => invokeApplicationAlchemyOperationalDeployment(options), /authorization was denied/u);
  assert.equal(providerCalls, 0); receipt.checks.deniedAuthorityBeforeEffect = true; await save();
  grants.add('deployment.apply');
  await assert.rejects(() => invokeApplicationAlchemyOperationalDeployment({ ...options, input: { planDigest: 'not-admitted' } }), /input is invalid/u);
  assert.equal(providerCalls, 0); receipt.checks.changedInputBeforeEffect = true; await save();
  await new Promise(resolve => reservation.close(resolve)); reservation = undefined;
  receipt.status = 'applying'; await save();
  const result = await invokeApplicationAlchemyOperationalDeployment(options);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.result, { planDigest, transaction: 'applied' });
  assert.equal(providerCalls, 1);
  receipt.checks.operationalMethodSucceeded = true; await save();
  assert.deepEqual(result.identity, identity);
  const readHistory = () => withApplicationAlchemyOperationalLease({ stateRoot: root }, deployment, async lease => {
    await authorizeAdmission(expectedAdmission);
    const recovered = await admitApplicationAlchemyDeploymentOperation({ ...admission, inputDigest, effect: method.effect.identity, lease });
    assert.deepEqual(recovered, identity);
    const keys = await lease.listRecordKeys('deployment-operations/v1/');
    assert.equal(keys.length, 1);
    const record = await lease.readRecord(keys[0]);
    assert.equal(record.revision, 1);
    assert.deepEqual(record.value.identity, identity);
    assert.equal(record.value.binding.inputDigest, inputDigest);
    assert.equal(record.value.binding.planDigest, planDigest);
    receipt.checks.frameworkAdmissionRecoveredAcrossLease = true;
    return readApplicationAlchemyOperationalEffectReceipts(lease, recovered, { contract: method.effect });
  });
  const history = await readHistory();
  assert.equal(history.revision, 2);
  assert.deepEqual(history.receipts.map(value => value.status), ['admitted', 'succeeded']);
  assert.deepEqual(history.receipts[1], result);
  receipt.checks.durableSuccessAcrossLease = true; await save();
  await assert.rejects(() => invokeApplicationAlchemyOperationalDeployment({ ...options, expectedRevision: 2 }), /not invoked/u);
  await assert.rejects(() => invokeApplicationAlchemyOperationalDeployment({ ...options, expectedRevision: 2, input: { planDigest, extra: 'changed' } }), /input is invalid/u);
  await withApplicationAlchemyOperationalLease({ stateRoot: root }, deployment, async lease => {
    for (const changed of [{ planDigest: `sha256:${'0'.repeat(64)}` }, { inputDigest: `sha256:${'0'.repeat(64)}` }]) {
      await assert.rejects(() => admitApplicationAlchemyDeploymentOperation({ ...admission, inputDigest,
        effect: method.effect.identity, ...changed, lease }), /recover the original/u);
    }
  });
  receipt.checks.changedPlanAndInputConflictWithAdmission = true;
  assert.equal(providerCalls, 1);
  assert.deepEqual(await readHistory(), history);
  receipt.checks.duplicateRefusedWithoutSecondEffect = true;
  receipt.checks.changedInputPreservesReceipt = true; await save();
  const connection = await applicationLocalPostgresRuntimeConnection({ artifactDirectory, hostname: '127.0.0.1', port });
  const client = createApplicationPostgresSql(Redacted.value(connection), { max: 1, connect_timeout: 5, idle_timeout: 1 });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { await client.unsafe('SELECT 1'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    assert.ok(ready, 'Restricted SQL readiness timed out');
    assert.equal((await client.unsafe('SELECT current_user'))[0].current_user, 'archimancy_runtime');
    const roles = await client.unsafe('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit FROM pg_roles WHERE rolname=current_user');
    assert.ok(Object.values(roles[0]).every(value => value === false));
    await assert.rejects(() => client.unsafe('CREATE ROLE forbidden_role'));
    await client.begin(async tx => {
      await tx.unsafe('CREATE TABLE method_rows (id integer PRIMARY KEY, value text NOT NULL)');
      await tx.unsafe("INSERT INTO method_rows VALUES (1, 'owned-row')");
    });
    assert.equal((await client.unsafe('SELECT value FROM method_rows'))[0].value, 'owned-row');
    await docker(['exec', containerName, 'psql', '-U', 'archimancy', '-d', 'archimancy', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE TABLE restricted_rows (id integer PRIMARY KEY); INSERT INTO restricted_rows VALUES (1),(2); ALTER TABLE restricted_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY one_row ON restricted_rows TO archimancy_runtime USING (id=1); GRANT SELECT ON restricted_rows TO archimancy_runtime;']);
    assert.deepEqual((await client.unsafe('SELECT id FROM restricted_rows ORDER BY id')).map(row => row.id), [1]);
    receipt.checks.restrictedSqlReadinessAndRls = true; await save();
  } finally { await client.end({ timeout: 5 }); }
  const stateRoot = join(root, 'operational-leases-v1');
  for (const file of await readdir(stateRoot, { recursive: true })) {
    if (!file.startsWith('leases.sqlite3')) continue;
    const bytes = await readFile(join(stateRoot, file));
    for (const credential of credentials) assert.ok(!bytes.includes(credential), 'Credential entered operational state');
  }
  receipt.checks.statePrivacy = true; await save();
  await withApplicationAlchemyOperationalLease({ stateRoot: root }, deployment, async lease => {
    await authorize({ identity, operationId: 'deployment.apply' });
    await lease.assertCurrent();
    const state = applicationAlchemyOperationalState(lease);
    await runApplicationAlchemyEffect(destroy({ stack: Stack(lease.identity.key,
      { providers: providers(), state }, applicationLocalPostgresResourcesFromPlan(contribution)), stage: 'resources' }), { state, configuration });
    await lease.assertCurrent();
  });
  assert.equal(await docker(['volume', 'inspect', volumeName, '--format', '{{.Name}}']), volumeName);
  receipt.checks.volumeRetainedAfterDestroy = true; await save();
  await docker(['volume', 'rm', volumeName]);
  assert.ok(!(await docker(['container', 'ls', '--all', '--format', '{{.Names}}'])).split('\n').includes(containerName));
  assert.ok(!(await docker(['volume', 'ls', '--format', '{{.Name}}'])).split('\n').includes(volumeName));
  receipt.checks.ownedResourcesDisposed = true;
  receipt.providerCalls = providerCalls; receipt.status = 'passed'; await save();
  console.log('Native operational method qualification passed.');
} catch {
  receipt.status = 'failed-preserved'; receipt.providerCalls = providerCalls; await save();
  console.error('Native operational method qualification failed; private receipt and original identity preserved. Do not retry.');
  process.exitCode = 1;
} finally {
  if (reservation) await new Promise(resolve => reservation.close(resolve));
}
