import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Stack } from 'alchemy/Stack';
import { deploy } from 'alchemy/Deploy';
import { destroy } from 'alchemy/Destroy';
import { providers } from 'alchemy/Docker/Providers';
import * as Redacted from 'effect/Redacted';
import * as ConfigProvider from 'effect/ConfigProvider';
import { applicationLocalPostgresResources } from '../../dist/local-postgres-resources.js';
import { ensureApplicationLocalPostgresNetwork } from '../../dist/local-postgres-network.js';
import { localPostgresBootstrapScript } from '../../dist/local-postgres-bootstrap.js';
import { createApplicationLocalPostgresArtifacts, readApplicationLocalPostgresArtifacts } from '../../dist/local-postgres-artifacts.js';
import { applicationLocalPostgresRuntimeConnection } from '../../dist/local-postgres-connection.js';
import { createApplicationPostgresSql } from '../../../runtime-postgres/dist/sql.js';
import { applicationAlchemyState } from '../../dist/state.js';
import { runApplicationAlchemyEffect } from '../../dist/runtime.js';
import { applicationAlchemyOperationalIdentity } from '../../dist/operational-identity.js';
import { applicationAlchemyOperationalState } from '../../dist/operational-state.js';
import { withApplicationAlchemyOperationalLease } from '../../dist/deployment-lease.js';

const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/u, '').split(/=(.*)/su).slice(0, 2)));
const operational = args.operational === 'true';
const runtimeBootstrap = args.runtimeBootstrap === 'true';
const detachBridge = args.detachBridge === 'true';
const maxConnections = args.maxConnections === undefined ? undefined : Number(args.maxConnections);
assert.match(args.context ?? '', /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u);
const selectedSet = args.selectedPlan ? JSON.parse(await readFile(args.selectedPlan, 'utf8')) : undefined;
const selectedPlans = selectedSet?.plans?.filter(plan => plan.profile.id === args.profile);
if (selectedSet) {
  assert.equal(selectedSet.apiVersion, 'archimancy.implementationPlanSet/v1alpha1');
  assert.equal(selectedPlans.length, 1);
}
const selectedImplementations = selectedPlans?.[0]?.implementations.filter(implementation =>
  implementation.identity.provider.export === 'Database.postgres.local'
  && implementation.configuration.context === args.context);
if (selectedSet) assert.equal(selectedImplementations.length, 1);
const implementationId = selectedImplementations?.[0]?.id ?? args.implementationId ?? 'database.primary';
assert.ok(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(implementationId)
  || /^archimancy:\/\/applications\/[^/?#\s]+\/providers\/[^/?#\s]+$/u.test(implementationId));
assert.match(args.image ?? '', /^postgres@sha256:[a-f0-9]{64}$/u);
const exec = promisify(execFile);
const docker = async argv => (await exec('docker', ['--context', args.context, ...argv], { timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
const previous = args.resume ? JSON.parse(await readFile(join(args.resume, 'receipt.json'), 'utf8')) : undefined;
if (previous) {
  assert.equal(await realpath(previous.root), await realpath(args.resume));
  assert.equal(previous.status, 'failed-preserved');
  assert.equal(previous.context, args.context);
  assert.equal(previous.implementationId ?? 'database.primary', implementationId);
  assert.equal(previous.image, args.image);
  assert.equal(previous.maxConnections, maxConnections);
  assert.equal(previous.operational ?? false, operational);
  assert.equal(previous.runtimeBootstrap ?? false, runtimeBootstrap);
  assert.equal(previous.detachBridge ?? false, detachBridge);
  assert.equal(previous.checks.initialApply, true);
  assert.equal(previous.checks.sameIdentityReapply, true);
  assert.equal(previous.checks.restartRetainsData, undefined);
  assert.match(previous.containerName, /^archimancy-native-pg-[a-f0-9]{16}$/u);
  assert.equal(previous.volumeName, `${previous.containerName}-data`);
  assert.match(previous.containerId, /^[a-f0-9]{64}$/u);
  assert.ok(Number.isInteger(previous.port) && previous.port >= 20000 && previous.port < 30000);
}
const root = previous ? await realpath(args.resume) : await mkdtemp(join(tmpdir(), 'archimancy-native-postgres-'));
process.chdir(root); // The Alchemy configuration loader must not inspect a repository .env.
const suffix = previous ? previous.containerName.slice('archimancy-native-pg-'.length) : randomUUID().replaceAll('-', '').slice(0, 16);
const containerName = `archimancy-native-pg-${suffix}`;
const volumeName = `${containerName}-data`;
// New bootstrap fixtures consume the source-owned materializer. Historical
// receipts keep their exact paths; no retained credential is ever regenerated.
const artifactDirectory = join(root, 'postgres-artifacts');
const artifacts = runtimeBootstrap && (!previous || previous.artifactLayout === 'native-v1')
  ? await (previous ? readApplicationLocalPostgresArtifacts(artifactDirectory) : createApplicationLocalPostgresArtifacts(artifactDirectory))
  : undefined;
const credentialFile = artifacts?.credentialFile ?? join(root, 'credential');
const secret = previous || artifacts ? await readFile(credentialFile, 'utf8') : randomBytes(32).toString('hex');
if (!previous && !artifacts) await writeFile(credentialFile, secret, { mode: 0o600, flag: 'wx' });
const runtimeCredentialFile = artifacts?.runtimeBootstrap.credentialFile ?? join(root, 'runtime-credential');
const bootstrapScriptFile = artifacts?.runtimeBootstrap.scriptFile ?? join(root, 'runtime-bootstrap.sh');
const runtimeSecret = runtimeBootstrap ? await readFile(runtimeCredentialFile, 'utf8') : undefined;
if (runtimeBootstrap) assert.equal(await readFile(bootstrapScriptFile, 'utf8'), localPostgresBootstrapScript);
let reservation;
let port = previous?.port;
for (let attempt = 0; !previous && attempt < 100; attempt++) {
  port = 20000 + Math.floor(Math.random() * 10000);
  const server = createServer();
  if (await new Promise(resolve => { server.once('error', () => resolve(false)); server.listen(port, '127.0.0.1', () => resolve(true)); })) {
    reservation = server; break;
  }
}
assert.ok(previous || reservation, 'No fixture port reservation');
const receiptPath = join(root, 'receipt.json');
if (previous) {
  // An exclusive retained checkpoint also prevents two continuations from racing.
  const checkpoint = join(root, 'receipt-before-restart-resume.json');
  const original = await readFile(checkpoint, 'utf8').then(JSON.parse, () => undefined);
  if (original) {
    assert.equal(original.containerId, previous.containerId);
    assert.equal(original.implementationId, previous.implementationId);
    assert.equal(original.volumeName, previous.volumeName);
  } else {
    await writeFile(checkpoint, `${JSON.stringify(previous, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  }
  assert.equal(await docker(['inspect', containerName, '--format', '{{.Id}}']), previous.containerId);
  assert.equal(await docker(['inspect', containerName, '--format', '{{.State.Status}}']), 'exited');
  assert.equal(await docker(['volume', 'inspect', volumeName, '--format', '{{.Name}}']), volumeName);
}
const receipt = previous ?? { root, context: args.context, implementationId, image: args.image, containerName, volumeName, port, maxConnections, operational, runtimeBootstrap, detachBridge, ...(artifacts ? { artifactLayout: 'native-v1' } : {}), checks: {}, status: 'prepared' };
const save = async () => writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
await save();
console.log(`Receipt: ${receiptPath}`);
const runCampaign = async (lease) => {
  const state = lease ? applicationAlchemyOperationalState(lease) : applicationAlchemyState({ root });
  const stackName = lease?.identity.key ?? `native-postgres-${suffix}`;
  if (lease) { receipt.epoch = lease.epoch; receipt.stackName = stackName; await save(); }
  const stack = () => Stack(stackName, { providers: providers(), state }, applicationLocalPostgresResources({
    implementationId, context: args.context, containerName, volumeName,
    image: args.image, port, credentialFile, maxConnections,
    ...(runtimeBootstrap ? { runtimeBootstrap: { credentialFile: runtimeCredentialFile, scriptFile: bootstrapScriptFile } } : {}),
  }));
  // Deploy normally compares persisted declarations. As in the native AWS backend,
  // force runs native reconciliation so an apply also repairs out-of-band drift.
  const apply = async () => {
    const applied = await runApplicationAlchemyEffect(deploy({ stack: stack(), stage: 'qualification', force: true }), { state, configuration: ConfigProvider.fromUnknown({}) });
    const network = await ensureApplicationLocalPostgresNetwork({ implementationId, context: args.context, containerName,
      containerId: applied.container.id, volumeName, image: args.image, port, credentialFile,
      ...(runtimeBootstrap ? { runtimeBootstrap: { credentialFile: runtimeCredentialFile, scriptFile: bootstrapScriptFile } } : {}) });
    if (network === 'repaired') { receipt.checks.exactBridgeRepairCount = (receipt.checks.exactBridgeRepairCount ?? 0) + 1; await save(); }
    return applied;
  };
  const sql = async query => docker(['exec', containerName, 'psql', '-U', 'archimancy', '-d', 'archimancy', '-Atc', query]);
  // Only the environment variable name enters argv. Never expose child errors:
  // they can contain provider diagnostics; the campaign records fixed failures.
  const runtimeSql = async (query, password = runtimeSecret) => (await exec('docker', [
    '--context', args.context, 'exec', '-e', 'PGPASSWORD', containerName,
    'psql', '-X', '-h', '127.0.0.1', '-U', 'archimancy_runtime', '-d', 'archimancy', '-v', 'ON_ERROR_STOP=1', '-Atc', query,
  ], { env: { ...process.env, PGPASSWORD: password }, timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
  const withProjectedClient = async operation => {
    const connection = await applicationLocalPostgresRuntimeConnection({ artifactDirectory, hostname: '127.0.0.1', port });
    const client = createApplicationPostgresSql(Redacted.value(connection), { max: 1, connect_timeout: 5, idle_timeout: 1 });
    try { return await operation(client); } finally { await client.end({ timeout: 5 }); }
  };
  const ready = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      try { if (await (runtimeBootstrap ? runtimeSql('SELECT 1') : sql('SELECT 1')) === '1') return; } catch { /* bounded readiness only */ }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('Fixture database readiness timed out');
  };
  let stage = 'before-apply';
  try {
    // Reservation release immediately precedes the native effect; an occupied bind must fail rather than remap.
    if (reservation) await new Promise(resolve => reservation.close(resolve));
    reservation = undefined;
    receipt.status = 'applying'; await save();
    if (!previous) {
      const applied = await apply();
      assert.match(applied.container.id, /^[a-f0-9]{64}$/u);
      receipt.containerId = applied.container.id;
      await ready(); receipt.checks.initialApply = true; await save();
      await sql("CREATE TABLE native_retention (id integer PRIMARY KEY, value text NOT NULL); INSERT INTO native_retention VALUES (1, 'retained-row');");
      if (runtimeBootstrap) {
        assert.equal(await runtimeSql('SELECT current_user'), 'archimancy_runtime');
        assert.equal(await runtimeSql('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit FROM pg_roles WHERE rolname = current_user'), 'f|f|f|f|f|f');
        await assert.rejects(() => runtimeSql('SELECT 1', `${runtimeSecret}-incorrect`));
        await assert.rejects(() => runtimeSql('SELECT * FROM native_retention'));
        await assert.rejects(() => runtimeSql('CREATE ROLE forbidden_runtime_role'));
        await runtimeSql("CREATE TABLE runtime_retention (id integer PRIMARY KEY, value text NOT NULL); INSERT INTO runtime_retention VALUES (1, 'runtime-retained-row');");
        await sql("CREATE TABLE restricted_rows (id integer PRIMARY KEY); INSERT INTO restricted_rows VALUES (1), (2); ALTER TABLE restricted_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY one_row ON restricted_rows TO archimancy_runtime USING (id = 1); GRANT SELECT ON restricted_rows TO archimancy_runtime;");
        assert.equal(await runtimeSql('SELECT id FROM restricted_rows ORDER BY id'), '1');
        receipt.checks.restrictedRuntimeBootstrap = true; await save();
        if (artifacts) {
          await withProjectedClient(async client => {
            assert.equal((await client.unsafe('SELECT current_user'))[0].current_user, 'archimancy_runtime');
            await client.begin(async transaction => {
              await transaction.unsafe("CREATE TABLE projected_runtime_retention (id integer PRIMARY KEY, value text NOT NULL)");
              await transaction.unsafe("INSERT INTO projected_runtime_retention VALUES (1, 'projected-retained-row')");
            });
          });
          receipt.checks.sourceRuntimeProjection = true; await save();
        }
      }
      const reapplied = await apply();
      assert.equal(reapplied.container.id, applied.container.id);
      assert.equal(await sql('SELECT value FROM native_retention WHERE id = 1'), 'retained-row');
      receipt.checks.sameIdentityReapply = true; await save();
      await docker(['stop', applied.container.id]);
      if (detachBridge) {
        await docker(['network', 'disconnect', '-f', 'bridge', applied.container.id]);
        assert.equal(await docker(['inspect', applied.container.id, '--format', '{{json .NetworkSettings.Networks}}']), '{}');
        receipt.checks.injectedDetachedDefaultBridge = true; await save();
      }
    }
    stage = 'retained-native-apply';
    const restarted = await apply();
    stage = 'retained-runtime-readiness';
    assert.equal(restarted.container.id, receipt.containerId);
    await ready();
    if (maxConnections !== undefined) {
      assert.equal(await sql('SHOW max_connections'), String(maxConnections));
      receipt.checks.explicitConnectionCapacity = true; await save();
    }
    assert.equal(await sql('SELECT value FROM native_retention WHERE id = 1'), 'retained-row');
    if (runtimeBootstrap) {
      assert.equal(await runtimeSql('SELECT value FROM runtime_retention WHERE id = 1'), 'runtime-retained-row');
      assert.equal(await runtimeSql('SELECT id FROM restricted_rows ORDER BY id'), '1');
      receipt.checks.restrictedRuntimeRetained = true; await save();
      if (artifacts) {
        stage = 'retained-projected-client';
        await withProjectedClient(async client => {
          assert.equal((await client.unsafe('SELECT value FROM projected_runtime_retention WHERE id = 1'))[0].value, 'projected-retained-row');
          assert.deepEqual((await client.unsafe('SELECT id FROM restricted_rows ORDER BY id')).map(row => row.id), [1]);
        });
        receipt.checks.sourceRuntimeProjectionRetained = true; await save();
      }
    }
    receipt.checks.restartRetainsData = true; await save();
    stage = 'state-privacy';
    const stateDirectory = join(root, lease ? 'operational-leases-v1' : 'alchemy-state');
    const files = await readdir(stateDirectory, { recursive: true });
    for (const file of files.filter(file => lease ? file.startsWith('leases.sqlite3') : file.endsWith('.json'))) {
      const bytes = await readFile(join(stateDirectory, file));
      for (const credential of [secret, runtimeSecret].filter(Boolean)) {
        assert.ok(!bytes.includes(Buffer.from(credential)), 'Credential entered state');
      }
    }
    receipt.checks.statePrivacy = true; await save();
    stage = 'native-destroy';
    await runApplicationAlchemyEffect(destroy({ stack: stack(), stage: 'qualification' }), { state, configuration: ConfigProvider.fromUnknown({}) });
    assert.equal(await docker(['volume', 'inspect', volumeName, '--format', '{{.Name}}']), volumeName);
    receipt.checks.volumeRetainedAfterDestroy = true; await save();
    // Explicit disposal of this newly created test volume after retention evidence, never an original application volume.
    await docker(['volume', 'rm', volumeName]);
    receipt.checks.fixtureVolumeDisposed = true;
    receipt.status = 'passed'; await save();
    console.log('Native local PostgreSQL qualification passed.');
  } catch (cause) {
    receipt.status = 'failed-preserved'; receipt.failureStage = stage;
    receipt.failureClass = cause instanceof Error ? cause.name : 'non-error';
    receipt.failureNetworkGuard = String(cause).includes('Native PostgreSQL Docker network identity');
    receipt.failureDiagnostic = String(cause).replaceAll(secret, '[REDACTED]')
      .replaceAll(runtimeSecret ?? '', runtimeSecret ? '[REDACTED]' : '').slice(0, 1200);
    await save();
    console.error('Native local PostgreSQL qualification failed; inspect private receipt and preserve original fixture identity.');
    process.exitCode = 1;
  } finally {
    if (reservation) await new Promise(resolve => reservation.close(resolve));
  }

};
if (operational) {
  const identity = applicationAlchemyOperationalIdentity({ application: 'native-postgres-qualification', name: suffix });
  await withApplicationAlchemyOperationalLease({ stateRoot: root, owner: 'native-postgres-qualification' }, identity, runCampaign);
  if (receipt.status === 'passed') { receipt.checks.operationalLeaseCompleted = true; await save(); }
} else {
  await runCampaign();
}
