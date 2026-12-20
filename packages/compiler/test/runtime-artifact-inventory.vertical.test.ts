import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { typeKroContainerArtifactReference } from '../src/pipeline/application-artifacts.js';
import { readLocalApplicationHostArtifact, readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-runtime-inventory-'));
  const source = join(root, 'receiver.mjs'), manifest = join(root, 'bundle.json');
  const code = 'export const inert = true;';
  await writeFile(source, code);
  const entry = { name: 'receiver', nodeId: 'gateway.receiver', source: 'receiver.mjs',
    digest: `sha256:${createHash('sha256').update(code).digest('hex')}`,
    executionNodeIds: ['gateway.receiver'], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 },
    frameworkCredentials: [{ kind: 'task-query-authority', environmentName: `ARCHIMANCY_TASK_QUERY_AUTHORITY_${'A'.repeat(64)}` }] };
  const save = async (value = entry) => writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1',
    kind: 'TypeKroCompositionBundle', metadata: { name: 'inert' }, spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, reactive: [value] } }));
  await save();
  return { root, source, manifest, entry, save };
}

it('shares digest, membership, readiness and all canonical framework credentials with the API/compiler reader', async () => {
  const f = await fixture();
  try {
    const [artifact] = await readLocalRuntimeArtifacts(f.manifest, f.root);
    expect(artifact).toMatchObject({ source: f.source, executionNodeIds: f.entry.executionNodeIds,
      databaseConsumerNodeIds: [], readiness: f.entry.readiness, frameworkCredentials: f.entry.frameworkCredentials });
    await writeFile(f.source, 'changed source');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('digest mismatch');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('checks the complete executable digest across multiple reads', async () => {
  const f = await fixture();
  try {
    const body = 'export const inert = true;\n//' + 'a'.repeat(128 * 1024);
    const digest = `sha256:${createHash('sha256').update(body).digest('hex')}`;
    await writeFile(f.source, body);
    await f.save({ ...f.entry, digest });
    expect((await readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes'))[0]?.digest).toBe(digest);
    await writeFile(f.source, body.slice(0, -1) + 'b');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow('digest mismatch');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('verifies the retained launcher, executable and source map in a Kubernetes bundle', async () => {
  const f = await fixture();
  try {
    const sourceMap = `${f.source}.map`;
    await writeFile(sourceMap, '{"version":3,"mappings":""}');
    const container = await emitGeneratedApplicationContainer({
      graphName: 'inert',
      workloadName: 'receiver',
      role: 'stream-processor',
      artifactDir: f.root,
      sourcePath: f.source,
      sourceMapPath: sourceMap,
      entrypoint: '/app/receiver.mjs',
      baseImage: `node:22-alpine@sha256:${'0'.repeat(64)}`,
      sourceDigest: f.entry.digest,
      packRetainedRuntime: true,
    });
    const reference = typeKroContainerArtifactReference(container);
    const entry = { ...f.entry, container: reference };
    await f.save(entry);
    expect(reference.retainedPayload?.sourcePath).toBe('receiver.mjs.gz');
    expect(await readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes'))
      .toEqual([expect.objectContaining({ source: f.source, digest: f.entry.digest })]);
    expect(await readLocalRuntimeArtifacts(f.manifest, f.root, 'aws'))
      .toEqual([expect.objectContaining({ source: f.source, digest: f.entry.digest })]);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'local')).rejects.toThrow('digest mismatch');

    const invalidPath = { ...entry, container: { ...reference,
      retainedPayload: { ...reference.retainedPayload, sourcePath: '../receiver.mjs.gz' } } };
    await f.save(invalidPath);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow('RETAINED_RUNTIME_INVALID_PAYLOAD');
    await f.save(entry);
    const launcher = await readFile(f.source);
    await writeFile(f.source, 'export const changed = true;');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow('RETAINED_RUNTIME_LAUNCHER_DIGEST_MISMATCH');
    await writeFile(f.source, launcher);
    for (const member of [`${f.source}.gz`, `${sourceMap}.gz`]) {
      const original = await readFile(member);
      await writeFile(member, 'damaged retained member');
      await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow();
      await writeFile(member, original);
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('refuses malformed readiness without an alive-PID fallback', async () => {
  const f = await fixture();
  try {
    await f.save({ ...f.entry, readiness: { path: '//foreign/ready', port: 8080 } });
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('readiness requires an exact HTTP path');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('rejects a source symlink that escapes the compiler output root', async () => {
  const f = await fixture();
  const foreign = await mkdtemp(join(tmpdir(), 'archimancy-runtime-foreign-'));
  try {
    await writeFile(join(foreign, 'foreign.mjs'), 'export const inert = true;');
    await rm(f.source);
    await symlink(join(foreign, 'foreign.mjs'), f.source);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('escapes its build root');
  } finally { await rm(f.root, { recursive: true, force: true }); await rm(foreign, { recursive: true, force: true }); }
});

it('projects the actual standalone host into the same digest-checked workload inventory', async () => {
  const f = await fixture();
  const host = { nodeId: 'provider.ApplicationHost', databaseConsumerNodeIds: [], frameworkCredentials: [],
    localRuntime: { source: f.entry.source, digest: f.entry.digest,
      executionNodeIds: ['provider.ApplicationHost', 'objectStore.artifacts'],
      readiness: { path: '/__archimancy/v1/readyz', port: 3000 },
      runtimeEndpoints: [{ nodeId: 'gateway.receiver', environmentName: applicationRuntimeEndpointEnvironmentName('gateway.receiver') }] } };
  const save = async (value: unknown) => writeFile(f.manifest, JSON.stringify({
    apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, applicationHost: value },
  }));
  try {
    await save(host);
    expect(await readLocalApplicationHostArtifact(f.manifest, f.root)).toMatchObject({
      nodeId: host.nodeId, source: f.source, digest: f.entry.digest, role: 'http',
      readiness: host.localRuntime.readiness, runtimeEndpoints: host.localRuntime.runtimeEndpoints,
      executionNodeIds: [...host.localRuntime.executionNodeIds].sort(), databaseConsumerNodeIds: [],
    });
    await save({ ...host, localRuntime: { ...host.localRuntime, executionNodeIds: [host.nodeId, host.nodeId] } });
    await expect(readLocalApplicationHostArtifact(f.manifest, f.root)).rejects.toThrow('repeats a semantic node identity');
    await save({ ...host, localRuntime: { ...host.localRuntime, executionNodeIds: [''] } });
    await expect(readLocalApplicationHostArtifact(f.manifest, f.root)).rejects.toThrow('executionNodeIds');
    await save({ ...host, localRuntime: { source: f.entry.source, digest: f.entry.digest } });
    await expect(readLocalApplicationHostArtifact(f.manifest, f.root)).rejects.toThrow('generated readiness');
    await save(host); await writeFile(f.source, 'changed host');
    await expect(readLocalApplicationHostArtifact(f.manifest, f.root)).rejects.toThrow('digest mismatch');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('pairs target-specific readiness with the exact local source digest instead of lending it to cloud bytes', async () => {
  const f = await fixture();
  try {
    const localCode = 'export const localPublisher = true;';
    await writeFile(join(f.root, 'publisher.local.mjs'), localCode);
    const { readiness: cloudReadiness, ...cloud } = f.entry;
    const entry = { ...cloud, localSource: 'publisher.local.mjs',
      localDigest: `sha256:${createHash('sha256').update(localCode).digest('hex')}`, localReadiness: { path: '/ready', port: 54001 } };
    const save = (value: unknown) => writeFile(f.manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle', metadata: { name: 'inert' }, spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, lakehousePublishers: [value] } }));
    await save(entry);
    expect(await readLocalRuntimeArtifacts(f.manifest, f.root, 'local'))
      .toEqual([expect.objectContaining({ source: join(f.root, 'publisher.local.mjs'), digest: entry.localDigest, readiness: entry.localReadiness })]);
    const [cloudArtifact] = await readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes');
    expect(cloudArtifact?.source).toBe(f.source); expect(cloudArtifact?.digest).toBe(entry.digest);
    expect(cloudArtifact).not.toHaveProperty('readiness');
    for (const invalid of [
      { ...entry, localSource: undefined, localDigest: undefined },
      { ...entry, localReadiness: { path: '/ready', port: 0 } },
      { ...entry, localReadiness: { path: '/ready', port: 54001, inferred: true } },
      { ...entry, localReadiness: { path: '//foreign', port: 54001 } },
    ]) {
      await save(invalid);
      await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'local')).rejects.toThrow(/readiness|localReadiness/u);
      await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow(/readiness|localReadiness/u);
    }
    await save({ ...entry, localDigest: `sha256:${'0'.repeat(64)}` });
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'local')).rejects.toThrow('digest mismatch');
    void cloudReadiness;
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('round-trips the declared workflow signal slot through digest-checked inventory and rejects other roles', async () => {
  const f = await fixture();
  const save = (field: string, signalDatabaseConnectionEnvName: unknown) => writeFile(f.manifest, JSON.stringify({
    apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, [field]: [{ ...f.entry, signalDatabaseConnectionEnvName }] },
  }));
  try {
    await save('workflows', 'NEUTRAL_DATABASE_URL');
    expect((await readLocalRuntimeArtifacts(f.manifest, f.root))[0]?.signalDatabaseConnectionEnvName).toBe('NEUTRAL_DATABASE_URL');
    await save('reactive', 'NEUTRAL_DATABASE_URL');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('signal database slot is malformed');
    await save('workflows', 'WRONG-NAME');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('signal database slot is malformed');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('preserves explicit endpoint requirement phases in the digest-checked bundle reader and rejects unknown phases', async () => {
  const f = await fixture();
  try {
    // typecast: Closed portable endpoint phases and omission are distinct compatibility controls.
    for (const requiredAt of [undefined, 'startup', 'invocation'] as const) {
      const endpoint = { nodeId: 'provider.host', environmentName: applicationRuntimeEndpointEnvironmentName('provider.host'), ...(requiredAt ? { requiredAt } : {}) };
      await f.save({ ...f.entry, ...{ runtimeEndpoints: [endpoint] } });
      expect((await readLocalRuntimeArtifacts(f.manifest, f.root))[0]?.runtimeEndpoints).toEqual([endpoint]);
    }
    await f.save({ ...f.entry, ...{ runtimeEndpoints: [{ nodeId: 'provider.host', environmentName: applicationRuntimeEndpointEnvironmentName('provider.host'), requiredAt: 'later' }] } });
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('invalid requiredAt');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('preserves registered reader requirements through Local/cloud inventory and refuses malformed metadata', async () => {
  const f = await fixture();
  const requiredNativeEnvironment = { apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
    coverage: 'compiler-registered-readers', environmentNames: ['NEUTRAL_AUTHORITY', 'NEUTRAL_ENDPOINT'] };
  try {
    await f.save({ ...f.entry, ...{ requiredNativeEnvironment } });
    for (const target of ['local', 'kubernetes'] as const) {
      expect((await readLocalRuntimeArtifacts(f.manifest, f.root, target))[0]?.requiredNativeEnvironment).toEqual(requiredNativeEnvironment);
    }
    for (const value of [{ ...requiredNativeEnvironment, environmentNames: ['NEUTRAL_ENDPOINT', 'NEUTRAL_ENDPOINT'] },
      { ...requiredNativeEnvironment, apiVersion: 'foreign' }, { ...requiredNativeEnvironment, environmentNames: ['WRONG-NAME'] }]) {
      await f.save({ ...f.entry, ...{ requiredNativeEnvironment: value } });
      await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('REQUIRED_NATIVE_ENVIRONMENT_METADATA_INVALID');
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each([
  ["import '@neutral/unavailable'; throw new Error('MUST_NOT_EXECUTE');", 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED'],
  ["import 'node:path'; console.log(module, exports);", 'LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED'],
])('native inventory refuses verified emitted bytes with unavailable imports or free CJS globals: %s', async (code, reason) => {
  const f = await fixture();
  try {
    await writeFile(f.source, code);
    const entry = { ...f.entry, digest: `sha256:${createHash('sha256').update(code).digest('hex')}` };
    await f.save(entry);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'local')).rejects.toThrow(reason);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).resolves.toHaveLength(1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('keeps safe typeof loader feature detection compatible with the current ESM parser', async () => {
  const f = await fixture();
  try {
    const code = "import 'node:path'; console.log(typeof module, typeof exports);";
    await writeFile(f.source,code); await f.save({ ...f.entry,digest:`sha256:${createHash('sha256').update(code).digest('hex')}` });
    await expect(readLocalRuntimeArtifacts(f.manifest,f.root,'local')).resolves.toHaveLength(1);
  } finally { await rm(f.root,{ recursive:true,force:true }); }
});
