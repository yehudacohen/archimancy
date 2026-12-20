import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, statfs, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { type ApplicationLocalFixedCapacityBacking, type ApplicationLocalHatchetAllocation, localHatchetLiteImage, localHatchetPostgresImage } from '@archimancy/deployment-contract';
import { createApplicationPostgresSql } from '@archimancy/runtime-postgres';
import { createApplicationPostgresQueryRuntime } from '@archimancy/runtime-postgres/query-runtime';
import { archimancyVite } from '@archimancy/vite';
import { connect as connectNats } from 'nats';
import { build as viteBuild } from 'vite';
import { expect, it } from 'vitest';
import type { ApplicationPostgresSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { fixedBackingPlist } from '../../deployment-alchemy/src/local-fixed-capacity-command.js';
import { assertLocalHatchetDatabaseReady, localHatchetDatabaseFailureObservation } from '../../deployment-alchemy/src/local-hatchet-readiness.js';
import { localHatchetDefaultTenantId } from '../../deployment-alchemy/src/local-hatchet-resources.js';
import { observeApplicationLocalPostgresRestrictedRuntime, observeApplicationLocalPostgresStartupWaits } from '../../deployment-alchemy/src/local-postgres-connection.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { observeAuthorityWriteAndDispatch } from './fixtures/authority-observation.js';
import { type NativeSourceEvidence, readNativeSourceEvidence, sameNativeSourceEvidence } from './fixtures/local-native-source-evidence.js';
import { runRealCatalogTakeoverProof } from './fixtures/real-catalog-takeover-proof.js';
import { runRealCatalogWaitProof } from './fixtures/real-catalog-wait-proof.js';
import { runRealClosedQueryPortProof } from './fixtures/real-closed-query-port-proof.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_APPLICATION_LIVE === '1';
const catalogWait = process.env.ARCHIMANCY_LOCAL_NATIVE_CATALOG_WAIT_LIVE === '1';
const closedQueryPort = process.env.ARCHIMANCY_LOCAL_NATIVE_CLOSED_QUERY_SQL_LIVE === '1';
const managed = process.env.ARCHIMANCY_LOCAL_NATIVE_MANAGED_LIVE === '1';
const builtWeb = process.env.ARCHIMANCY_LOCAL_NATIVE_BUILT_WEB_LIVE === '1';
const objects = process.env.ARCHIMANCY_LOCAL_NATIVE_S3_LIVE === '1';
const hatchet = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_LIVE === '1';
const firstDispatchOnly = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_FIRST_DISPATCH_ONLY === '1';
const noCallerChild = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_NO_CALLER_CHILD_LIVE === '1';
// With NO_CALLER_CHILD: the echo workflow awaits the child workflow and returns its result (first dispatch only).
const childDispatch = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_CHILD_DISPATCH_LIVE === '1';
const childMessage = 'native child workflow ran';
// With FIRST_DISPATCH_ONLY: a 'chain:' input continues as new twice, and only while
// the admitted trusted context survives each continuation (0ad).
const continueAsNew = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_CONTINUE_LIVE === '1';
// With FIRST_DISPATCH_ONLY: the profile selects a production layout that merges four worker groups into two
// (production layouts P2); the first dispatch runs a workflow in each merged worker.
const layoutLive = process.env.ARCHIMANCY_LOCAL_NATIVE_HATCHET_LAYOUT_LIVE === '1';
const liveReceiptPath = process.env.ARCHIMANCY_NATIVE_LIVE_RECEIPT;
const fixedCapacity = process.env.ARCHIMANCY_LOCAL_NATIVE_FIXED_CAPACITY_LIVE === '1';

/** Real local-Docker profile only; this is not Kubernetes/OrbStack-k8s acceptance. */
it.skipIf(!enabled)(firstDispatchOnly ? 'dispatches the first workflow immediately after API Ready and proves owning cleanup' : 'owns generated HTTP startup, update, process/database restart and awaited teardown in one API claim', async () => {
  const repositoryRoot = await realpath(fileURLToPath(new URL('../../../', import.meta.url)));
  const sourceStateStart = await readNativeSourceEvidence(repositoryRoot);
  let sourceStateEnd: NativeSourceEvidence | undefined;
  let sourceDrift: boolean | null = null;
  const objectMarker = 'retained in API-owned S3';
  let verifiedObjectReads = 0;
  const context = 'orbstack';
  const docker = async (...args: string[]) => (await exec('docker', ['--context', context, ...args],
    { timeout: 60_000, maxBuffer: 1024 * 1024 })).stdout.trim();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-application-live-')));
  // This is a disposable authored browser/server application, not a module of
  // the server-only SDK package. Preserve the browser dependency-zone guard.
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-application-live-'));
  const source = join(sourceRoot, 'app.ts');
  const name = `archimancy-native-app-${randomUUID().slice(0, 12)}`;
  const volumeName = `${name}-data`;
  const applicationName = managed || objects || hatchet ? `native-http-${randomUUID().slice(0, 12)}` : 'native-http-application';
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application: applicationName, entrypoint: source,
    compositionName: 'composition', profile: 'local', stateRoot: join(root, 'authority'),
    privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released-v071'),
    configurationEnvironment: {}, environment: 'fresh',
    genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${name}` };
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  let inspector: Awaited<ReturnType<typeof openLocalNativeAtomicOperationStore>> | undefined;
  let volumeIdentity: string | undefined;
  let activationRequested = false;
  const managedVolumes: { name: string; container: string; identity: string; containerId: string }[] = [];
  const objectVolumes: typeof managedVolumes = [];
  const backingCustody: { readonly kind: 'events' | 'objects'; readonly implementationId: string;
    readonly backing: ApplicationLocalFixedCapacityBacking; readonly volumeName: string; readonly containerName: string; readonly fileIdentity: string;
    readonly directoryIdentity: string; readonly imageUUID: string; readonly manifestFingerprint: string }[] = [];
  const workflowCustody: { readonly allocation: ApplicationLocalHatchetAllocation;
    volumeIdentity?: string; databaseContainerId?: string; engineContainerId?: string;
    networkIdentity?: string; tokenFingerprint?: string }[] = [];
  const ownedPids = new Set<number>();
  const phaseProofs: unknown[] = [];
  let eventSequence: number | undefined;
  const failures: unknown[] = [];
  let applicationFailureCode: string | undefined;
  let webPort: number | undefined;
  const buildWeb = async (marker: string) => {
    const modules = join(sourceRoot, 'node_modules/@hono');
    if (!await readFile(join(sourceRoot, 'package.json'), 'utf8').catch(cause => {
      if (cause?.code === 'ENOENT') return undefined;
      throw cause;
    })) {
      // This authored fixture declares and resolves the same installed public
      // HTTP adapter already used by the compiler. No source alias or install.
      const entry = createRequire(resolve('packages/compiler/package.json')).resolve('@hono/node-server');
      const dependencyRoot = resolve(dirname(entry), '..');
      const dependency: { readonly name: string; readonly version: string } =
        JSON.parse(await readFile(join(dependencyRoot, 'package.json'), 'utf8'));
      if (dependency.name !== '@hono/node-server') throw new Error('Unexpected public HTTP adapter dependency');
      await writeFile(join(sourceRoot, 'package.json'), JSON.stringify({ name: 'native-built-web-fixture', private: true,
        type: 'module', dependencies: { '@hono/node-server': dependency.version } }), { flag: 'wx' });
      await mkdir(modules, { recursive: true });
      await symlink(dependencyRoot, join(modules, 'node-server'));
    }
    await writeFile(join(sourceRoot, 'browser.ts'), 'import "./style.css"; export const browser = true;');
    await writeFile(join(sourceRoot, 'style.css'), `body { color: rebeccapurple; } /* ${marker} */`);
    await viteBuild({ root: sourceRoot, configFile: false, envFile: false, envDir: false, logLevel: 'silent',
      plugins: [archimancyVite({ application: source, compositionName: 'composition', profile: 'local' })],
      build: { outDir: '.output/public', rollupOptions: { input: join(sourceRoot, 'browser.ts') } },
    });
    await writeFile(join(sourceRoot, 'web-server.ts'), `import { serve } from '@hono/node-server';
import { handleArchimancyRequest, closeArchimancyGateway } from './.archimancy/generated/gateway.generated.ts';
const server = serve({ hostname: process.env.HOST, port: Number(process.env.PORT),
  fetch: async request => new URL(request.url).pathname === '/'
    ? new Response(${JSON.stringify(`<html><body>${marker}</body></html>`)}, { headers: { 'content-type': 'text/html' } })
    : await handleArchimancyRequest(request) });
process.once('SIGTERM', () => {
  server.close(async () => { await closeArchimancyGateway(); process.exit(0); });
});
`);
    await viteBuild({ root: sourceRoot, configFile: false, envFile: false, envDir: false, logLevel: 'silent',
      plugins: [archimancyVite({ application: source, compositionName: 'composition', profile: 'local',
        serverArtifact: { outputDirectory: '.output', entrypoint: 'server/index.mjs' } })],
      ssr: { noExternal: true },
      build: { ssr: join(sourceRoot, 'web-server.ts'), outDir: '.output/server',
        rollupOptions: { output: { entryFileNames: 'index.mjs' } } },
    });
  };
  const webSnapshot = async () => {
    const state = await inspector?.read(configuration.operationId);
    const process = state?.applicationExecution?.processes.find(value => new URL(value.healthUrl).port === String(webPort));
    if (!webPort || !state || state.applicationExecution?.state !== 'ready' || !process) throw new Error('Built web application is not ready');
    ownedPids.add(process.pid);
    return { state, process };
  };
  const verifyWeb = async (marker: string) => {
    const { process } = await webSnapshot();
    const response = await fetch(new URL('/', process.healthUrl), { signal: AbortSignal.timeout(10_000) });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(marker);
  };
  if (liveReceiptPath) await writeFile(liveReceiptPath + '.initial.json', JSON.stringify({ root, sourceRoot, container: name, volume: volumeName, application: applicationName, context, firstDispatchOnly, source: sourceStateStart }, null, 2), { flag: 'wx', mode: 0o600 });
  console.info(JSON.stringify({ fixture: 'local-native-application', root, sourceRoot, container: name, volume: volumeName }));
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const inspectVolume = async () => {
    const value: unknown = JSON.parse(await docker('volume', 'inspect', volumeName));
    if (!Array.isArray(value) || !object(value[0]) || value[0].Name !== volumeName
      || !object(value[0].Labels) || typeof value[0].Labels['alchemy::archimancy-volume-claim'] !== 'string') {
      throw new Error('Fixture volume ownership is not established');
    }
    return JSON.stringify({ name: value[0].Name, createdAt: value[0].CreatedAt,
      claim: value[0].Labels['alchemy::archimancy-volume-claim'] });
  };
  // A failed startup can own infrastructure before it has any Ready receipt.
  // Capture that exact selection before closing the API/observer, so failure
  // teardown has the same physical custody checks as successful startup.
  const privateWorkflowToken = async (allocation: ApplicationLocalHatchetAllocation) => {
    // This is the exact fresh fixture's generated private artifact, never an
    // ambient Secret/.env source. Its value is never printed or serialized.
    const path = join(allocation.artifactDirectory, 'worker-token');
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== 0o600
      || metadata.uid !== allocation.artifactUid || await realpath(path) !== path) throw new Error('Workflow token artifact custody is invalid');
    const token = (await readFile(path, 'utf8')).trim();
    if (!token) throw new Error('Workflow token artifact is incomplete');
    return token;
  };
  const fileAbsent = async (path: string) => {
    try { await lstat(path); return false; }
    catch (cause) { if (object(cause) && cause.code === 'ENOENT') return true; throw cause; }
  };
  const readBacking = async (implementationId: string, backing: ApplicationLocalFixedCapacityBacking) => {
    const image = await lstat(backing.imagePath, { bigint: true });
    const directory = await lstat(backing.rootPath, { bigint: true });
    const manifestPath = join(backing.rootPath, 'custody.json');
    const manifest = await lstat(manifestPath, { bigint: true });
    const uid = BigInt(process.getuid?.() ?? 0);
    if (!image.isFile() || image.isSymbolicLink() || (image.mode & 0o777n) !== 0o600n || image.uid !== uid
      || !directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o777n) !== 0o700n || directory.uid !== uid
      || !manifest.isFile() || manifest.isSymbolicLink() || (manifest.mode & 0o777n) !== 0o600n || manifest.uid !== uid
      || await realpath(backing.imagePath) !== backing.imagePath || await realpath(backing.rootPath) !== backing.rootPath
      || await realpath(manifestPath) !== manifestPath) throw new Error('Owned backing artifact custody is invalid');
    const bytes = await readFile(manifestPath);
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!object(value) || value.version !== 1 || !object(value.identity)) throw new Error('Owned backing manifest is invalid');
    const identity = value.identity;
    const fileIdentity = `${image.dev}:${image.ino}`, directoryIdentity = `${directory.dev}:${directory.ino}`;
    if (identity.bindingId !== implementationId || identity.imagePath !== backing.imagePath
      || identity.mountPath !== backing.mountPath || identity.capacityBytes !== 1073741824
      || identity.fileIdentity !== fileIdentity || identity.directoryIdentity !== directoryIdentity
      || typeof identity.imageUUID !== 'string' || !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/u.test(identity.imageUUID)) {
      throw new Error('Owned backing observed identity is incomplete');
    }
    return { fileIdentity, directoryIdentity, imageUUID: identity.imageUUID,
      manifestFingerprint: createHash('sha256').update(bytes).digest('hex') };
  };
  const verifyBackings = async (phase: string, stopped = false) => {
    if (!fixedCapacity) return;
    // Failed compilation/admission may never have issued a backing. Teardown
    // still proves no attachment under this fresh owned fixture root.
    if (!stopped || backingCustody.length) expect(backingCustody).toHaveLength(2);
    // Read-only test observer only; all backing creation/mount/delete effects remain inside API root.
    const observationScope = { assertCurrent: async () => {
      const state = await inspector?.read(configuration.operationId);
      if (stopped ? Boolean(state?.epoch || state?.pending)
        : !state || state.applicationExecution?.state !== 'ready' || !state.epoch || state.pending?.epoch !== state.epoch) {
        throw new Error('Owned fixture API phase changed during backing observation');
      }
    }, signal: AbortSignal.timeout(60000) };
    const info = await fixedBackingPlist(observationScope, '/usr/bin/hdiutil', ['info', '-plist']);
    const observedBackings: unknown[] = [];
    if (!object(info) || !Array.isArray(info.images)) throw new Error('Backing attachment readback is invalid');
    if (stopped) expect(info.images.filter(image => object(image) && typeof image['image-path'] === 'string'
      && image['image-path'].startsWith(configuration.privateArtifactRoot + '/'))).toHaveLength(0);
    for (const custody of backingCustody) {
      const matches = info.images.filter(image => object(image) && image['image-path'] === custody.backing.imagePath);
      if (stopped) {
        expect(matches).toHaveLength(0);
        expect(await fileAbsent(custody.backing.mountPath)).toBe(true);
        if (custody.kind === 'objects') {
          expect(await fileAbsent(custody.backing.rootPath)).toBe(true);
          observedBackings.push({ kind: custody.kind, implementationId: custody.implementationId,
            disposition: 'deleted', imageAbsent: true, mountAbsent: true });
          continue;
        }
      } else {
        expect(matches).toHaveLength(1);
        const volumes: unknown = JSON.parse(await docker('volume', 'inspect', custody.volumeName));
        if (!Array.isArray(volumes) || !object(volumes[0]) || volumes[0].Driver !== 'local'
          || !object(volumes[0].Options)) throw new Error('Owned fixed capacity named volume is missing');
        expect(volumes[0].Options).toEqual({ type: 'none', o: 'bind', device: custody.backing.mountPath });
        const containers: unknown = JSON.parse(await docker('container', 'inspect', custody.containerName));
        if (!Array.isArray(containers) || !object(containers[0]) || !Array.isArray(containers[0].Mounts)) {
          throw new Error('Owned fixed capacity container is missing');
        }
        expect(containers[0].Mounts.filter(mount => object(mount) && mount.Destination === '/data'))
          .toEqual([expect.objectContaining({ Type: 'volume', Name: custody.volumeName, Destination: '/data', RW: true })]);
        const attachment = matches[0];
        if (!object(attachment) || attachment.blocksize !== 512 || attachment.blockcount !== 2097152
          || attachment.writeable !== true || !Array.isArray(attachment['system-entities'])) throw new Error('Owned1Gi mount is invalid');
        const mounted = attachment['system-entities'].filter(entity => object(entity) && entity['mount-point'] !== undefined);
        expect(mounted).toHaveLength(1);
        expect(mounted[0]).toMatchObject({ 'mount-point': custody.backing.mountPath });
        // hdiutil can report only a content-hint; diskutil below proves the actual APFS type.
        const mountedVolume = mounted[0];
        if (!object(mountedVolume) || typeof mountedVolume['dev-entry'] !== 'string'
          || !/^\/dev\/disk[0-9]+(?:s[0-9]+)?$/u.test(mountedVolume['dev-entry'])) throw new Error('Owned mounted device is invalid');
        const roots = attachment['system-entities'].filter(entity => object(entity) && entity['content-hint'] === 'GUID_partition_scheme');
        if (roots.length !== 1 || !object(roots[0]) || typeof roots[0]['dev-entry'] !== 'string') throw new Error('Owned root disk is invalid');
        const volume = await fixedBackingPlist(observationScope, '/usr/sbin/diskutil', ['info', '-plist', mountedVolume['dev-entry']]);
        if (!object(volume) || volume.DeviceNode !== mountedVolume['dev-entry'] || volume.FilesystemType !== 'apfs'
          || volume.MountPoint !== custody.backing.mountPath || typeof volume.VolumeUUID !== 'string') throw new Error('Owned APFS UUID observation is invalid');
        expect(volume.VolumeUUID.toUpperCase()).toBe(custody.imageUUID);
        const mount = await lstat(custody.backing.mountPath, { bigint: true });
        const filesystem = await statfs(custody.backing.mountPath, { bigint: true });
        const actualBytes = filesystem.blocks * filesystem.bsize;
        expect(actualBytes).toBeGreaterThan(0n); expect(actualBytes).toBeLessThanOrEqual(BigInt(custody.backing.capacityBytes));
        const current = await readBacking(custody.implementationId, custody.backing);
        observedBackings.push({ kind: custody.kind, implementationId: custody.implementationId,
          imageFileIdentity: current.fileIdentity, directoryIdentity: current.directoryIdentity,
          imageUUID: volume.VolumeUUID.toUpperCase(), uuidObservation: 'diskutil',
          mountedDevice: mountedVolume['dev-entry'], rootDevice: roots[0]['dev-entry'],
          mountedFileIdentity: `${mount.dev}:${mount.ino}`, filesystemCapacityBytes: actualBytes.toString(),
          filesystemBlockSize: filesystem.bsize.toString(), filesystemBlocks: filesystem.blocks.toString(),
          nominalImageBytes: attachment.blockcount * attachment.blocksize, mounted: true });
      }
      if (stopped) {
        const current = await readBacking(custody.implementationId, custody.backing);
        observedBackings.push({ kind: custody.kind, implementationId: custody.implementationId, disposition: 'retained',
          imageFileIdentity: current.fileIdentity, directoryIdentity: current.directoryIdentity,
          imageUUID: current.imageUUID, uuidObservation: 'signed-retained-manifest', mounted: false });
      }
      expect(await readBacking(custody.implementationId, custody.backing)).toEqual({ fileIdentity: custody.fileIdentity,
        directoryIdentity: custody.directoryIdentity, imageUUID: custody.imageUUID, manifestFingerprint: custody.manifestFingerprint });
    }
    phaseProofs.push({ phase: 'fixed-capacity:' + phase, stopped,
      backings: observedBackings, eventSequence, objectEvidence: objects ? { key: 'lifetime-proof',
        marker: objectMarker, verifiedReads: verifiedObjectReads } : undefined });
  };
  const captureCustody = async () => {
    const state = await inspector?.read(configuration.operationId);
    for (const value of state?.applicationExecution?.processes ?? []) ownedPids.add(value.pid);
    if (!volumeIdentity && await docker('volume', 'ls', '--filter', `name=^${volumeName}$`, '--format', '{{.Name}}')) {
      volumeIdentity = await inspectVolume();
    }
    for (const entry of [...(state?.selection.managedEventLogs ?? []).map(event => ({ event, kind: 'events' })),
      ...(state?.selection.managedObjectStores ?? []).map(event => ({ event, kind: 'objects' }))]) {
      const event = entry.event, volumes = entry.kind === 'objects' ? objectVolumes : managedVolumes;
      const physical = event.physical;
      if (fixedCapacity && physical.fixedCapacityBacking
        && !backingCustody.some(value => value.implementationId === event.implementationId)
        && !await fileAbsent(join(physical.fixedCapacityBacking.rootPath, 'custody.json'))) {
        const kind = entry.kind === 'objects' ? 'objects' : 'events';
        backingCustody.push({ kind, implementationId: event.implementationId, backing: physical.fixedCapacityBacking,
          volumeName: physical.volumeName, containerName: physical.containerName,
          ...await readBacking(event.implementationId, physical.fixedCapacityBacking) });
      }
      if (volumes.some(volume => volume.name === physical.volumeName)) continue;
      if (!await docker('volume', 'ls', '--filter', `name=^${physical.volumeName}$`, '--format', '{{.Name}}')) continue;
      const values: unknown = JSON.parse(await docker('volume', 'inspect', physical.volumeName));
      if (!Array.isArray(values) || !object(values[0]) || values[0].Name !== physical.volumeName
        || !object(values[0].Labels) || typeof values[0].Labels['alchemy::archimancy-volume-claim'] !== 'string') {
        throw new Error('Managed fixture volume ownership is not established');
      }
      const ids = await docker('container', 'ls', '--all', '--filter', `name=^/${physical.containerName}$`, '--format', '{{.ID}}');
      volumes.push({ name: physical.volumeName, container: physical.containerName,
        identity: JSON.stringify({ createdAt: values[0].CreatedAt, labels: values[0].Labels }),
        containerId: ids ? await docker('container', 'inspect', physical.containerName, '--format', '{{.Id}}') : '' });
    }
    for (const selected of state?.selection.managedWorkflows ?? []) {
      const allocation = selected.allocation;
      let custody = workflowCustody.find(value => value.allocation.implementationId === allocation.implementationId);
      if (!custody) { custody = { allocation }; workflowCustody.push(custody); }
      if (!custody.volumeIdentity && await docker('volume', 'ls', '--filter', `name=^${allocation.databaseVolumeName}$`, '--format', '{{.Name}}')) {
        const values: unknown = JSON.parse(await docker('volume', 'inspect', allocation.databaseVolumeName));
        if (!Array.isArray(values) || !object(values[0]) || values[0].Name !== allocation.databaseVolumeName
          || !object(values[0].Labels) || typeof values[0].Labels['alchemy::archimancy-volume-claim'] !== 'string') throw new Error('Workflow database volume custody is not established');
        custody.volumeIdentity = JSON.stringify({ createdAt: values[0].CreatedAt, labels: values[0].Labels });
      }
      // typecast: Controlled fixture members and tuple cases exercise exact custody, readiness and refusal semantics.
      for (const [container, key] of [[allocation.databaseContainerName, 'databaseContainerId'],
        [allocation.liteContainerName, 'engineContainerId']] as const) {
        if (custody[key] || !await docker('container', 'ls', '--all', '--filter', `name=^/${container}$`, '--format', '{{.ID}}')) continue;
        const values: unknown = JSON.parse(await docker('container', 'inspect', container));
        if (!Array.isArray(values) || !object(values[0]) || typeof values[0].Id !== 'string'
          || !object(values[0].Config) || !object(values[0].Config.Labels)
          || typeof values[0].Config.Labels['alchemy::archimancy-container-claim'] !== 'string') throw new Error('Workflow container custody is not established');
        custody[key] = values[0].Id;
      }
      if (!custody.networkIdentity && await docker('network', 'ls', '--filter', `name=^${allocation.networkName}$`, '--format', '{{.ID}}')) {
        const values: unknown = JSON.parse(await docker('network', 'inspect', allocation.networkName));
        if (!Array.isArray(values) || !object(values[0]) || values[0].Name !== allocation.networkName
          || !object(values[0].Labels) || typeof values[0].Labels['alchemy::archimancy-network-claim'] !== 'string') throw new Error('Workflow network custody is not established');
        custody.networkIdentity = JSON.stringify({ id: values[0].Id, labels: values[0].Labels });
      }
      const bootstrap = await readFile(join(allocation.artifactDirectory, 'bootstrap-state'), 'utf8').catch(cause => {
        if (object(cause) && cause.code === 'ENOENT') return undefined;
        throw cause;
      });
      if (!custody.tokenFingerprint && bootstrap === 'complete\n') {
        custody.tokenFingerprint = createHash('sha256').update(await privateWorkflowToken(allocation)).digest('hex');
      }
    }
  };
  const snapshot = async () => {
    const state = await inspector?.read(configuration.operationId);
    const process = state?.applicationExecution?.processes.find(value => value.nodeId.endsWith('server.api'));
    if (!state || state.applicationExecution?.state !== 'ready' || !process) throw new Error('Application is not ready');
    for (const value of state.applicationExecution.processes) ownedPids.add(value.pid);
    return { state, process };
  };
  const wait = async (predicate: () => Promise<boolean>) => {
    const deadline = performance.now() + (hatchet ? 120_000 : 45_000);
    while (!await predicate()) {
      if (performance.now() >= deadline) throw new Error('Owned application recovery deadline expired');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  lifetime: try {
    if (firstDispatchOnly && (!hatchet || managed || objects || builtWeb || fixedCapacity || catalogWait || closedQueryPort)) {
      throw new Error('Cold dispatch proof requires the isolated owned Hatchet/HTTP/PostgreSQL fixture');
    }
    if (continueAsNew && !firstDispatchOnly) throw new Error('The continue-as-new chain runs only with the first-dispatch Hatchet fixture');
    if (layoutLive && (!firstDispatchOnly || noCallerChild || continueAsNew)) throw new Error('The layout run uses only the first-dispatch Hatchet fixture');
    if (closedQueryPort && (managed || objects || hatchet || fixedCapacity || builtWeb || catalogWait)) {
      throw new Error('NATIVE_QUERY_PORT_COMBINED_CAMPAIGN_REFUSED');
    }
    if (fixedCapacity && (!managed || !objects || hatchet || builtWeb)) {
      throw new Error('Local1Gi qualification requires managed+S3 and a separate non-Hatchet/non-web run');
    }
    if (builtWeb && !managed) throw new Error('Built web qualification requires the existing managed application fixture');
    // Exact public cached image selection: no credentials read, alternate
    // provider, implicit pull or user-supplied SQL service is introduced.
    const digests: unknown = JSON.parse(await docker('image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}'));
    const digest = Array.isArray(digests) ? digests.find((value): value is string =>
      typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
    if (!digest) throw new Error('The selected Docker context needs the qualified postgres:17-alpine image');
    const image = digest.includes('/') ? digest : `docker.io/library/${digest}`;
    const probe = await exec('lsof', ['-nP', '-iTCP:8080'], { timeout: 10_000 }).then(
      () => 'occupied', cause => {
        if (object(cause) && cause.code === 1 && cause.stdout === '' && cause.stderr === '') return 'absent';
        throw cause;
      });
    if (probe !== 'absent') throw new Error('Generated HTTP listener 8080 is occupied; no provider effects were started');
    if (hatchet) {
      // Use the source owner's exact qualified image identities, with no pull
      // or substituted stack. Startup is still authorized only by the API.
      await docker('image', 'inspect', localHatchetLiteImage);
      await docker('image', 'inspect', localHatchetPostgresImage);
      const workerPort = await exec('lsof', ['-nP', '-iTCP:8081'], { timeout: 10000 }).then(() => 'occupied', cause => {
        if (object(cause) && cause.code === 1 && cause.stdout === '' && cause.stderr === '') return 'absent';
        throw cause;
      });
      if (workerPort !== 'absent') throw new Error('Generated workflow worker listener8081 is occupied; no provider effects were started');
    }
    const reservation = createServer();
    await new Promise<void>((accept, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', accept); });
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture database port');
    const port = address.port;
    await new Promise<void>((accept, reject) => reservation.close(cause => cause ? reject(cause) : accept()));
    const hostReservation = createServer();
    await new Promise<void>((accept, reject) => { hostReservation.once('error', reject); hostReservation.listen(0, '127.0.0.1', accept); });
    const hostAddress = hostReservation.address();
    if (!hostAddress || typeof hostAddress === 'string') throw new Error('Missing fixture host port');
    const hostPort = hostAddress.port;
    webPort = hostPort;
    await new Promise<void>((accept, reject) => hostReservation.close(cause => cause ? reject(cause) : accept()));
    const legacyTemplate = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
    let template = legacyTemplate;
    if (managed) {
      template = await readFile(resolve('packages/compiler/test/fixtures/native-local-http-migration.ts'), 'utf8');
      const identity = legacyTemplate.slice(legacyTemplate.indexOf('const authenticate ='), legacyTemplate.indexOf('const database ='));
      template = template.replace('application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));', identity);
      template = template.replace("application.profile('local', profile => {",
        "application.profile('local', profile => {\n  profile.provide(IdentityProvider, identity);");
      for (const entry of ['native-local-http-migrations', 'native-local-http-after.sql']) {
        await cp(resolve('packages/compiler/test/fixtures', entry), join(sourceRoot, entry), { recursive: true });
      }
      template = template.replaceAll('native-http-application', applicationName);
      template = template.replace("ApplicationHost.managed({ name: 'native-migration-host' })",
        `ApplicationHost.managed({ name: 'native-migration-host', port: ${hostPort} })`);
    }
    if (fixedCapacity) {
      const events = "EventLog.jetStream({ name: 'native-migration-events', namespace: 'native-migration-system' })";
      if (!template.includes(events)) throw new Error('Local1Gi authored EventLog fixture seam is missing');
      template = template.replace(events, "EventLog.jetStream({ name: 'native-migration-events', namespace: 'native-migration-system', storageSize: '1Gi', stream: 'NATIVE_FIXED_LIFETIME' })");
      template = template.replace("application.model(records, { name: 'Record', database: relational });",
        "export const Record = application.model(records, { name: 'Record', database: relational });");
    }
    if (objects) {
      if (!managed) template = template.replaceAll('native-http-application', applicationName);
      template = template.replace('import {', 'import { ObjectStorage,');
      template = template.replace("application.http('api').post('ping'", "const api = application.http('api');\napi.post('ping'");
      const declaration = `const ownedObjects = ObjectStorage.s3({ bucket: '${name}-objects', region: 'us-east-1',
  ownership: 'direct-provisioned', retention: '${fixedCapacity ? 'delete' : 'retain'}', forcePathStyle: true,
  credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'fixture-objects', namespace: 'default' },
  provisioning: { kind: 'local-s3'${fixedCapacity ? ", storageSize: '1Gi'" : ''} } });
application.provide(ObjectStorage, ownedObjects);\n`;
      template = template.replace("application.profile('local',", declaration + "application.profile('local',");
      template = template.replace("application.profile('local', profile => profile.provide(TransactionalDatabase, database));",
        "application.profile('local', profile => { profile.provide(ObjectStorage, ownedObjects); profile.provide(TransactionalDatabase, database); });");
      template = template.replace("application.profile('local', profile => {\n", "application.profile('local', profile => {\n  profile.provide(ObjectStorage, ownedObjects);\n");
      const objectSource = `
export const Artifacts = application.objectStore('artifacts', { mode: 'immutable', maxObjectBytes: 4096,
  contentTypes: ['text/plain'], deletion: 'retained' });
export const PutArtifact = api.post('put-artifact', '/object-put', {
  input: type({ key: 'string', value: 'string' }), output: type({ stored: 'boolean' }),
}, async ({ input }) => { await Artifacts.put({ key: input.key, body: input.value, contentType: 'text/plain' }); return { stored: true }; }).public();
export const GetArtifact = api.post('get-artifact', '/object-get', {
  input: type({ key: 'string' }), output: type({ value: 'string' }),
}, async ({ input }) => { const body = await Artifacts.get(input.key); return { value: body ? new TextDecoder().decode(body) : '' }; }).public();
`;
      template = template.replace('export const composition = application.composition;', objectSource + '\nexport const composition = application.composition;');
      if (fixedCapacity) template = template.replace('export const composition = application.composition;', `
export const CreateRecord = api.post('create-record', '/record-create', {
  input: type({ id: 'string' }), output: Record.schema.select,
}, async ({ input }) => (await Record.create(input)).value).public();
export const composition = application.composition;`);

    }
    if (hatchet) {
      // Routes are published only when exported from the entrypoint.
      template = template.replace("application.http('api').post('ping'", "const api = application.http('api');\nexport const PingRoute = api.post('ping'");
      const workflowTemplate = await readFile(resolve('packages/compiler/test/fixtures/native-local-http-workflow.ts'), 'utf8');
      const declarations = workflowTemplate.slice(workflowTemplate.indexOf('const engine ='), workflowTemplate.indexOf("application.profile('local'")).replace('Scheduler.local()', 'Scheduler.hatchet()');
      const workflowStart = workflowTemplate.indexOf('export const Echo =');
      const workflowEnd = workflowTemplate.indexOf("api.post('ping'", workflowStart);
      if (workflowStart < 0 || workflowEnd < workflowStart) throw new Error('Public native workflow fixture boundary is invalid');
      let workflow = workflowTemplate.slice(workflowStart, workflowEnd)
        .replace("api.post('echo-workflow'", "export const EchoWorkflowRoute = api.post('echo-workflow'")
        .replace("api.post('start-echo-workflow'", "export const StartEchoWorkflowRoute = api.post('start-echo-workflow'");
      if (noCallerChild) {
        const echoBody = "async input => ({ id: input.id, message: 'native workflow is running' })";
        if (!workflow.includes(echoBody)) throw new Error('Neutral no-caller child fixture body changed.');
        // With child dispatch the child answers with its own message, so the parent's response proves the child ran.
        const childBody = childDispatch ? echoBody.replace('native workflow is running', childMessage) : echoBody;
        const child = `export const Child = application.workflow('native.lifetime.child.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', message: 'string' }),
}, { worker: { group: 'native-no-caller-child-worker' }, retries: 1 }, ${childBody});\n`;
        workflow = child + (childDispatch
          ? workflow.replace(echoBody, 'async input => await Child(input, { idempotencyKey: input.id })')
          : workflow);
      }
      if (continueAsNew) {
        const echoBody = "async input => ({ id: input.id, message: 'native workflow is running' })";
        if (!workflow.includes(echoBody)) throw new Error('Neutral continue-as-new fixture body changed.');
        workflow = workflow.replace(echoBody, `async (input, context) => {
  if (input.id.startsWith('chain:') && input.id.split(':').length < 4 && context.admission.trustedContext.values.nativeFixture === true) {
    context.continueAsNew({ id: input.id + ':next' });
  }
  return { id: input.id, message: 'native workflow is running' };
}`);
      }
      if (layoutLive) {
        // Four authored worker groups: the echo's own, and three more with one workflow each. The public echo route
        // runs a workflow in the second group (merged with the echo's) and one in the third (the other merged worker).
        const routeBody = "async ({ input }) => Echo(input, { idempotencyKey: input.id }, { timeoutMs: 90000 })";
        if (!workflow.includes(routeBody)) throw new Error('Neutral layout fixture route changed.');
        const child = (name: string, group: string) => `export const ${name} = application.workflow('native.lifetime.${group}.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', group: 'string' }),
}, { worker: { group: 'native-layout-${group}' }, retries: 1 }, async input => ({ id: input.id, group: '${group}' }));\n`;
        workflow = child('LayoutA', 'a') + child('LayoutB', 'b') + child('LayoutC', 'c') + workflow.replace(routeBody, `async ({ input }) => {
  const a = await LayoutA({ id: input.id }, { idempotencyKey: input.id + ':a' }, { timeoutMs: 90000 });
  const b = await LayoutB({ id: input.id }, { idempotencyKey: input.id + ':b' }, { timeoutMs: 90000 });
  const echo = await Echo(input, { idempotencyKey: input.id }, { timeoutMs: 90000 });
  return { id: echo.id, message: a.group === 'a' && b.group === 'b' ? echo.message : 'layout workflows did not run' };
}`);
      }
      if (!declarations || !workflow) throw new Error('Public native workflow fixture is missing');
      template = template.replace('import {', 'import { Scheduler, WorkflowEngine, WorkflowGateway,');
      template = template.replace("application.profile('local',", declarations + "application.profile('local',");
      template = template.replace("application.profile('local', profile => profile.provide(TransactionalDatabase, database));",
        "application.profile('local', profile => { profile.provide(TransactionalDatabase, database); });");
      template = template.replace("application.profile('local', profile => {",
        "application.profile('local', profile => { profile.provide(WorkflowEngine, engine); profile.provide(WorkflowGateway, gateway); profile.provide(Scheduler, localScheduler);"
        + (layoutLive ? " profile.defaults({ layout: { workers: [{ name: 'native-layout-front', members: ['native-lifetime-worker', 'native-layout-a'] },"
          + " { name: 'native-layout-back', members: ['native-layout-b', 'native-layout-c'], reason: 'load', note: 'child workflows run apart from the request path' }] } });" : ''));
      template = template.replaceAll('native-http-application', applicationName);
      template = template.replace('export const composition = application.composition;', workflow + '\nexport const composition = application.composition;');
    }
    if (builtWeb) {
      // Named exports are the supported web publication boundary. The direct
      // worker's public operation alone does not expose a route through SSR.
      template = template.replace("application.http('api').post('ping'", "export const Ping = application.http('api').post('ping'");
    }
    const authored = template.replace("context: 'inert-daemon'", `context: ${JSON.stringify(context)}`)
      .replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(image))
      .replace('port: 25439', `port: ${port}`).replace('inert-http-db', name).replace('inert-http-data', volumeName);
    await writeFile(source, authored, { flag: 'wx', mode: 0o600 });
    if (builtWeb) await buildWeb('initial authored Vite application');
    controller = await openApiLocalNativeOperationController(configuration);
    void controller.failed.then(cause => {
      const message = cause instanceof Error ? cause.message : '';
      applicationFailureCode = message.match(/(?:LOCAL_APPLICATION|APPLICATION_PROCESS|ALCHEMY_APPLICATION|LOCAL_OBJECT_STORAGE|LOCAL_JETSTREAM|LOCAL_HATCHET|LOCAL_FIXED_BACKING|LOCAL_FIXED_CAPACITY)_[A-Z_]+/u)?.[0] ?? 'UNCLASSIFIED_APPLICATION_FAILURE';
    });
    inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, {
      application: configuration.application, operationId: configuration.operationId, apiOwner: 'fixture-read-only-inspector' });
    activationRequested = true;
    expect(await controller.startApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    const readyAt = performance.now();
    const initial = await snapshot();
    if (noCallerChild) {
      const child = initial.state.applicationExecution?.processes.find(value => value.nodeId.endsWith('workflow-worker.native-no-caller-child-worker'));
      if (!child) throw new Error('LOCAL_NO_CALLER_WORKER_NOT_ISSUED');
      const health = await fetch(child.healthUrl, { signal: AbortSignal.timeout(10000) });
      try { expect(health.status).toBe(200); }
      finally { await health.body?.cancel(); }
      phaseProofs.push({ phase: 'no-caller-worker-ready', nodeId: child.nodeId, pid: child.pid,
        configurationDigest: child.configurationDigest, status: health.status, childDispatchClaimed: childDispatch });
    }
    if (layoutLive) {
      // The layout's two workers run; none of the four authored worker groups is a process of its own.
      const workers = (initial.state.applicationExecution?.processes ?? []).map(value => value.nodeId).filter(nodeId => nodeId.includes('workflow-worker.')).sort();
      phaseProofs.push({ phase: 'layout-workers-ready', workers });
      expect(workers.map(nodeId => nodeId.slice(nodeId.indexOf('workflow-worker.')))).toEqual(['workflow-worker.native-layout-back', 'workflow-worker.native-layout-front']);
    }
    // The process manifest (production layouts L6) lists exactly the live processes: the same ids and pids as the
    // Ready state, each pid alive, the same document through the controller and in the state directory.
    {
      const manifest = controller.processManifest();
      if (!manifest) throw new Error('Ready run has no process manifest');
      const fromFile: unknown = JSON.parse(await readFile(join(configuration.stateRoot, 'process-manifest.json'), 'utf8'));
      expect(fromFile).toEqual(JSON.parse(JSON.stringify(manifest)));
      const listed = (values: readonly { nodeId: string; pid: number }[]) => values.map(value => `${value.nodeId}:${value.pid}`).sort();
      expect(listed(manifest.processes)).toEqual(listed(initial.state.applicationExecution?.processes ?? []));
      for (const entry of manifest.processes) expect(() => process.kill(entry.pid, 0)).not.toThrow();
      expect(manifest).toMatchObject({ application: applicationName, profile: 'local', sequence: 1, layout: layoutLive });
      const workerGroups = manifest.processes.filter(entry => entry.kind === 'worker').map(entry => entry.group).sort();
      phaseProofs.push({ phase: 'process-manifest', processes: manifest.processes.map(entry => ({ kind: entry.kind, group: entry.group, units: entry.units })) });
      if (layoutLive) {
        // The groups are the layout's, with the authored units they merged.
        expect(workerGroups).toEqual(['native-layout-back', 'native-layout-front']);
        expect(manifest.processes.filter(entry => entry.kind === 'worker').map(entry => [...entry.units].sort().join(',')).sort())
          .toEqual(['native-layout-a,native-lifetime-worker', 'native-layout-b,native-layout-c']);
        expect(manifest.processes.find(entry => entry.group === 'native-layout-back')?.layout).toMatchObject({ kind: 'workers', reason: 'load' });
      }
    }
    if (hatchet) {
      // FIRST authenticated dispatch, before any SDK inventory/token/retention
      // probes or application warm-up. The selected worker and owned engine
      // were created solely by this actual public API root.
      const id = randomUUID(), dispatchedAt = performance.now();
      const evidence: { phase: string; readyToDispatchMs: number; requestMs?: number; httpStatus?: number;
        completed?: boolean; samples: unknown[] } = { phase: 'cold-first-dispatch', readyToDispatchMs: dispatchedAt - readyAt, samples: [] };
      phaseProofs.push(evidence);
      const response = await fetch(new URL('/workflow-echo', initial.process.healthUrl), { method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
        body: JSON.stringify({ id }), signal: AbortSignal.timeout(105000) });
      evidence.requestMs = performance.now() - dispatchedAt; evidence.httpStatus = response.status;
      if (response.status !== 200) { await response.body?.cancel(); throw new Error('LOCAL_WORKFLOW_COLD_DISPATCH_FAILED'); }
      expect(await response.json()).toEqual({ id, message: childDispatch ? childMessage : 'native workflow is running' }); evidence.completed = true;
      // Cover the first passive-monitor confirmation interval after dispatch.
      // No pre-dispatch delay, no fixture SQL mutation or engine warm-up.
      const deadline = performance.now() + 15000;
      do {
        const status = await controller.status();
        evidence.samples.push({ elapsedMs: Math.floor(performance.now() - readyAt), phase: status?.phase,
          applicationState: status?.applicationState, recovery: controller.recoveryObservation() });
        expect(applicationFailureCode).toBeUndefined();
        expect(status).toMatchObject({ applicationState: 'ready', revision: initial.state.revision });
        if (status?.phase !== 'ready') expect(controller.recoveryObservation()?.confirmation?.state).toBe('pending');
        if (performance.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 500));
      } while (evidence.samples.length < 40);
      expect(await controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready', revision: initial.state.revision });
      console.info(JSON.stringify({ fixture: 'api-hatchet-cold-first-dispatch', result: 'passed',
        readyToDispatchMs: evidence.readyToDispatchMs, requestMs: evidence.requestMs, samples: evidence.samples.length }));
    }
    expect(initial.state.epoch).toBeDefined();
    expect(initial.state.pending?.epoch).toBe(initial.state.epoch);
    expect(initial.state.execution).toBeUndefined();
    await captureCustody();
    if (firstDispatchOnly) {
      // Public start returns the provider run identity; the owner diagnostic
      // reads it through this exact active controller, never an ambient client.
      const bindings = await controller.workflowObservationBindings();
      expect(bindings).toHaveLength(1);
      const selectedBinding = bindings[0]; if (!selectedBinding) throw new Error('LIVE_WORKFLOW_OBSERVATION_BINDING_ABSENT');
      const observationInputId = randomUUID(), observationStartedAt = Date.now();
      const dispatchObservedWorkflow = () => fetch(new URL('/workflow-start', initial.process.healthUrl), { method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
        body: JSON.stringify({ id: observationInputId }), signal: AbortSignal.timeout(30000) });
      const authorityObserved = process.env.ARCHIMANCY_LOCAL_NATIVE_AUTHORITY_OBSERVATION_LIVE === '1'
        ? await observeAuthorityWriteAndDispatch(dispatchObservedWorkflow) : undefined;
      if (authorityObserved) phaseProofs.push(authorityObserved.evidence);
      const started = authorityObserved ? authorityObserved.value : await dispatchObservedWorkflow();
      if (started.status !== 200) { await started.body?.cancel(); throw new Error('LIVE_WORKFLOW_OBSERVATION_START_FAILED'); }
      const returned: unknown = await started.json();
      if (!object(returned) || typeof returned.workflowRunId !== 'string' || !returned.workflowRunId) throw new Error('LIVE_WORKFLOW_OBSERVATION_REFERENCE_INVALID');
      // HTTP gateway returns an opaque signed execution reference. The minimal
      // owner view deliberately accepts provider UUIDs only; do not decode an
      // unverified reference. Correlate this neutral fixture's public workflow name and a post-dispatch time window
      // through one bounded read; payloads are excluded.
      const selectedWorkflow = initial.state.selection.managedWorkflows?.find(value => value.bindingId === selectedBinding.bindingId);
      if (!selectedWorkflow) throw new Error('LIVE_WORKFLOW_OBSERVATION_BINDING_ABSENT');
      const listUrl = new URL(`/api/v1/stable/tenants/${localHatchetDefaultTenantId}/workflow-runs`, `http://127.0.0.1:${selectedWorkflow.allocation.apiPort}`);
      listUrl.searchParams.set('since', new Date(observationStartedAt - 5 * 60 * 1000).toISOString());
      listUrl.searchParams.set('limit', '16'); listUrl.searchParams.set('only_tasks', 'false'); listUrl.searchParams.set('include_payloads', 'false');
      const readInventory = async () => {
        const listed = await fetch(listUrl, { redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${await privateWorkflowToken(selectedWorkflow.allocation)}` } });
      if (listed.status !== 200) { await listed.body?.cancel(); throw new Error('LIVE_WORKFLOW_OBSERVATION_CORRELATION_UNAVAILABLE'); }
      const reader = listed.body?.getReader(); if (!reader) throw new Error('LIVE_WORKFLOW_OBSERVATION_CORRELATION_UNAVAILABLE');
      const chunks: Uint8Array[] = []; let byteCount = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; byteCount += part.value.byteLength;
        if (byteCount > 512 * 1024) throw new Error('LIVE_WORKFLOW_OBSERVATION_CORRELATION_TOO_LARGE'); chunks.push(part.value); }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        const inventory: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!object(inventory) || !Array.isArray(inventory.rows) || inventory.rows.length > 16) throw new Error('LIVE_WORKFLOW_OBSERVATION_CORRELATION_INVALID');
      return inventory.rows;
      };
      const correlationDeadline = performance.now() + 20_000;
      let matching: Record<string, unknown>[] = [];
      let rowCount = 0;
      while (performance.now() < correlationDeadline) {
        const rows = await readInventory(); rowCount = rows.length;
        matching = rows.filter((row): row is Record<string, unknown> => object(row) && row.workflowName === 'native.lifetime.echo.v1' && typeof row.workflowRunExternalId === 'string')
          .sort((a, b) => Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)));
        if (matching.length >= 2) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      phaseProofs.push({ phase: 'owner-fixture-correlation', rows: rowCount, matched: matching.length, payloadsRequested: false });
      const matched = matching[0], earlier = matching[1];
      if (matching.length !== 2 || !matched || !earlier || typeof matched.createdAt !== 'string' || typeof earlier.createdAt !== 'string'
        || !(Date.parse(matched.createdAt) > Date.parse(earlier.createdAt))
        || matched.workflowRunExternalId === earlier.workflowRunExternalId || typeof matched.workflowRunExternalId !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(matched.workflowRunExternalId)) throw new Error('LIVE_WORKFLOW_OBSERVATION_CORRELATION_PENDING');
      const workflowRunId = matched.workflowRunExternalId;
      let observed: Awaited<ReturnType<typeof controller.observeWorkflowRun>> | undefined;
      const activeController = controller;
      await wait(async () => {
        try { observed = await activeController.observeWorkflowRun(selectedBinding.bindingId, workflowRunId); }
        catch (cause) {
          if (cause instanceof Error && cause.message === 'LOCAL_HATCHET_WORKFLOW_RUN_NOT_OBSERVED') return false;
          throw cause;
        }
        return observed.root.state === 'succeeded';
      });
      if (!observed || !observed.tasks.length) throw new Error('LIVE_WORKFLOW_OBSERVATION_TASKS_UNOBSERVED');
      const text = JSON.stringify(observed);
      if (text.includes(await privateWorkflowToken(selectedWorkflow.allocation))) throw new Error('LIVE_WORKFLOW_OBSERVATION_SECRET_PRESENT');
      phaseProofs.push({ phase: 'owner-workflow-observation', publicStart: true, providerIdFromBoundedFixtureCorrelation: true, opaqueReferenceOpened: false, sameActiveController: true,
        selectedBinding: selectedBinding.bindingId, observation: observed });
      if (continueAsNew) {
        // The first run returns its own output; two fresh runs follow, the last one stops.
        await new Promise(resolve => setTimeout(resolve, 1000));
        const chainStartedAt = new Date().toISOString(), chainId = `chain:${randomUUID()}`;
        const chained = await fetch(new URL('/workflow-echo', initial.process.healthUrl), { method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
          body: JSON.stringify({ id: chainId }), signal: AbortSignal.timeout(105000) });
        if (chained.status !== 200) { await chained.body?.cancel(); throw new Error('LIVE_WORKFLOW_CONTINUE_DISPATCH_FAILED'); }
        expect(await chained.json()).toEqual({ id: chainId, message: 'native workflow is running' });
        let chainRows: Record<string, unknown>[] = [];
        const chainDeadline = performance.now() + 60_000;
        while (performance.now() < chainDeadline) {
          chainRows = (await readInventory()).filter((row): row is Record<string, unknown> => object(row) && row.workflowName === 'native.lifetime.echo.v1'
            && typeof row.createdAt === 'string' && Date.parse(row.createdAt) >= Date.parse(chainStartedAt));
          if (chainRows.length >= 3 && chainRows.every(row => row.status === 'COMPLETED')) break;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        // A fourth run would mean the chain did not stop; settle briefly before counting.
        await new Promise(resolve => setTimeout(resolve, 3000));
        chainRows = (await readInventory()).filter((row): row is Record<string, unknown> => object(row) && row.workflowName === 'native.lifetime.echo.v1'
          && typeof row.createdAt === 'string' && Date.parse(row.createdAt) >= Date.parse(chainStartedAt));
        phaseProofs.push({ phase: 'continue-as-new-chain', runs: chainRows.length, statuses: chainRows.map(row => row.status) });
        expect(chainRows.map(row => row.status)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED']);
        expect(new Set(chainRows.map(row => row.workflowRunExternalId)).size).toBe(3);
      }
      // After the cold first dispatch, qualify an actual PostgreSQL ErrorResponse
      // through the production readiness helper. Never replace the selected
      // engine's password or mutate its database; the denied credential exists
      // only in a separate owned fixture directory.
      expect(workflowCustody).toHaveLength(1);
      const custody = workflowCustody[0];
      if (!custody?.databaseContainerId) throw new Error('LIVE_HATCHET_DATABASE_CUSTODY_MISSING');
      const allocation = custody.allocation, containerId = custody.databaseContainerId;
      const current = async () => {
        const state = await inspector?.read(configuration.operationId);
        expect(state?.epoch).toBe(initial.state.epoch);
        expect(state?.pending?.epoch).toBe(initial.state.epoch);
        expect(state?.revision).toBe(initial.state.revision);
        expect(state?.applicationExecution?.state).toBe('ready');
        expect(state?.selection.managedWorkflows?.filter(value => value.allocation.implementationId === allocation.implementationId)
          .map(value => value.allocation)).toEqual([allocation]);
        const rows: unknown = JSON.parse(await docker('container', 'inspect', containerId));
        if (!Array.isArray(rows) || rows.length !== 1 || !object(rows[0]) || !object(rows[0].State)
          || !object(rows[0].Config) || !object(rows[0].NetworkSettings) || !object(rows[0].NetworkSettings.Ports)) {
          throw new Error('LIVE_HATCHET_DATABASE_PHYSICAL_OBSERVATION_INVALID');
        }
        expect(rows[0].Id).toBe(containerId);
        expect(rows[0].Name).toBe('/' + allocation.databaseContainerName);
        expect(rows[0].State.Running).toBe(true);
        expect(rows[0].Config.Image).toBe(allocation.postgresImage);
        expect(rows[0].NetworkSettings.Ports['5432/tcp']).toEqual([{ HostIp: '127.0.0.1', HostPort: String(allocation.databasePort) }]);
      };
      const input = { hostname: '127.0.0.1' as const, port: allocation.databasePort, database: 'hatchet', username: 'hatchet' as const,
        artifactDirectory: allocation.artifactDirectory, containerId, maxConnections: allocation.operationalDatabase.maxConnections };
      await assertLocalHatchetDatabaseReady(input, current);
      const deniedRoot = await mkdtemp(join(root, 'denied-database-credential-'));
      const deniedDirectory = join(deniedRoot, 'private');
      await mkdir(deniedDirectory, { mode: 0o700 });
      const deniedPassword = randomBytes(32).toString('base64url');
      await writeFile(join(deniedDirectory, 'postgres-password'), deniedPassword, { flag: 'wx', mode: 0o600 });
      try {
        const failure: unknown = await assertLocalHatchetDatabaseReady({ ...input, artifactDirectory: deniedDirectory }, current)
          .then(() => undefined, cause => cause);
        if (!(failure instanceof Error)) throw new Error('LIVE_HATCHET_DATABASE_AUTHENTICATION_DID_NOT_REFUSE');
        expect(failure.message).toBe('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
        expect(failure.cause).toBeUndefined();
        const observation = localHatchetDatabaseFailureObservation(failure);
        expect(observation).toMatchObject({ phase: 'operational-database', check: 'session-identity', failureClass: 'sqlstate', sqlState: '28P01', deadlineMs: 5000 });
        expect(JSON.stringify(observation)).not.toContain(deniedPassword);
        await assertLocalHatchetDatabaseReady(input, current);
        expect(await controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready', revision: initial.state.revision });
        phaseProofs.push({ phase: 'real-postgres-authentication-error', realServer: true, productionReadinessHelper: true,
          observation, healthyBefore: true, healthyAfter: true, selectedCredentialUnmodified: true });
      } finally { await rm(deniedRoot, { recursive: true }); }
      break lifetime; // Always reach the existing cleanup block below catch.
    }
    if (catalogWait || closedQueryPort) {
      // Authority state deliberately stores only selection/private references;
      // materialization is not reconstructed or fabricated by this fixture.
      const members = initial.state.selection.members.filter(member => member.physical.dockerContext === context
        && member.physical.containerName === name && member.physical.volumeName === volumeName
        && member.physical.loopbackPort === port && member.physical.image === image);
      if (members.length !== 1 || !members[0]) throw new Error('NATIVE_BOOTSTRAP_SELECTED_MEMBER_INVALID');
      const selected = members[0];
      if (selected.runtimeCredentialSource.source !== 'generated') throw new Error('NATIVE_BOOTSTRAP_GENERATED_RUNTIME_CREDENTIAL_REQUIRED');
      const artifactRelative = relative(configuration.privateArtifactRoot, selected.physical.artifactRoot);
      if (!artifactRelative || isAbsolute(artifactRelative) || artifactRelative.split(sep).includes('..')) {
        throw new Error('NATIVE_BOOTSTRAP_PRIVATE_ARTIFACT_SCOPE_INVALID');
      }
      const anchor = { epoch: initial.state.epoch, selectionDigest: initial.state.selectionDigest,
        applicationEpoch: initial.state.applicationExecution?.epoch, workloadDigest: initial.state.applicationExecution?.workloadDigest,
        member: JSON.stringify(selected) };
      const current = async () => {
        if (!controller || !inspector) throw new Error('NATIVE_BOOTSTRAP_API_SCOPE_UNAVAILABLE');
        // status() uses liveApplicationStatus(), which asserts the active
        // operational lease and exact live authority row before projection.
        const status = await controller.status();
        if (status?.phase !== 'ready' || status.applicationState !== 'ready') throw new Error('NATIVE_BOOTSTRAP_API_NOT_READY');
        const state = await inspector.read(configuration.operationId);
        const member = state?.selection.members.find(value => value.implementationId === selected.implementationId);
        if (!state || state.epoch !== anchor.epoch || state.selectionDigest !== anchor.selectionDigest
          || state.applicationExecution?.state !== 'ready' || state.applicationExecution.epoch !== anchor.applicationEpoch
          || state.applicationExecution.workloadDigest !== anchor.workloadDigest || JSON.stringify(member) !== anchor.member) {
          throw new Error('NATIVE_BOOTSTRAP_AUTHORITY_CHANGED');
        }
      };
      const client = async (): Promise<ApplicationPostgresSql> => {
        await current();
        // The existing source-owned observer validates fresh artifact custody,
        // reads only runtime-password and re-proves the restricted SQL role.
        // The ephemeral capability grants no new endpoint or role authority;
        // exact selected/current checks bracket its issue and every query.
        const binding = await observeApplicationLocalPostgresRestrictedRuntime({
          artifactDirectory: selected.physical.artifactRoot, hostname: '127.0.0.1', port: selected.physical.loopbackPort });
        await current();
        const sql = createApplicationPostgresSql(binding.environmentValue(), {
          max: 1, idle_timeout: 20, connect_timeout: 5, prepare: false });
        return {
          unsafe: async (query, parameters) => {
            await current(); const result = await sql.unsafe(query, parameters); await current(); return result;
          },
          begin: async work => {
            await current();
            const result = await sql.begin(transaction => work({ ...transaction, unsafe: async (query, parameters) => {
              await current(); const result = await transaction.unsafe(query, parameters); await current(); return result;
            } }));
            await current(); return result;
          },
          ...(sql.json ? { json: (value: unknown) => sql.json?.(value) } : {}),
          end: options => sql.end(options),
        };
      };
      if (closedQueryPort) {
        const evidence = await runRealClosedQueryPortProof({ assertCurrent: current, createRuntime: async () => {
          await current();
          const binding = await observeApplicationLocalPostgresRestrictedRuntime({
            artifactDirectory: selected.physical.artifactRoot, hostname: '127.0.0.1', port: selected.physical.loopbackPort });
          await current();
          return createApplicationPostgresQueryRuntime(binding.environmentValue(), {
            max: 1, idle_timeout: 20, connect_timeout: 5, prepare: false });
        } });
        phaseProofs.push({ phase: 'real-postgres-closed-query-port', evidence });
        break lifetime; // Keep the existing owning cleanup and joined close.
      }
      if (catalogWait) {
        const binding = await observeApplicationLocalPostgresRestrictedRuntime({
          artifactDirectory: selected.physical.artifactRoot, hostname: '127.0.0.1', port: selected.physical.loopbackPort });
        await current();
        const evidence = await runRealCatalogWaitProof({ client, assertCurrent: current,
          observe: () => observeApplicationLocalPostgresStartupWaits(binding, current) });
        phaseProofs.push({ phase: 'real-postgres-catalog-wait', evidence });
        const takeover = await runRealCatalogTakeoverProof({ client, assertCurrent: current });
        phaseProofs.push({ phase: 'real-postgres-catalog-winner-abort', evidence: takeover });
      }
    }
    if (managed) expect(managedVolumes).toHaveLength(1);
    if (objects) expect(objectVolumes).toHaveLength(1);
    if (hatchet) expect(workflowCustody).toHaveLength(1);
    const containerId = await docker('container', 'inspect', name, '--format', '{{.Id}}');
    expect(await docker('exec', containerId, 'postgres', '--version')).toMatch(/PostgreSQL\) 17\./u);
    const invoke = async (message: string) => {
      const response = await fetch(`${new URL(initial.process.healthUrl).origin}/ping`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(),
          'x-native-test-identity': 'native-user' },
        body: '{}', signal: AbortSignal.timeout(10_000) });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(message);
    };
    const unauthorized = await fetch(`${new URL(initial.process.healthUrl).origin}/ping`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) });
    expect(unauthorized.status).toBe(401);
    await unauthorized.body?.cancel();
    await invoke('generated application is running');
    const invokeObject = async (path: string, payload: Readonly<Record<string, string>>) => {
      const current = await snapshot();
      const response = await fetch(new URL(path, current.process.healthUrl), { method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
      expect(response.status).toBe(200);
      return await response.text();
    };
    const verifyObject = async () => {
      if (objects) {
        expect(await invokeObject('/object-get', { key: 'lifetime-proof' })).toContain(objectMarker);
        verifiedObjectReads++;
      }
    };
    if (objects) {
      expect(await invokeObject('/object-put', { key: 'lifetime-proof', value: objectMarker })).toContain('true');
      await verifyObject();
    }
    const recordId = randomUUID();
    const verifyEvent = async () => {
      if (!fixedCapacity) return;
      const state = await inspector?.read(configuration.operationId);
      const selected = state?.selection.managedEventLogs?.[0];
      if (!selected) throw new Error('Owned selected EventLog is missing');
      const connection = await connectNats({ servers: [`nats://127.0.0.1:${selected.physical.loopbackPort}`], timeout: 5000 });
      try {
        const manager = await connection.jetstreamManager({ timeout: 5000 });
        await wait(async () => {
          const info = await manager.streams.info('NATIVE_FIXED_LIFETIME');
          expect(info.config.storage).toBe('file');
          if (eventSequence !== undefined) {
            expect(new TextDecoder().decode((await manager.streams.getMessage('NATIVE_FIXED_LIFETIME', { seq: eventSequence })).data)).toContain(recordId);
            return true;
          }
          for (let seq = info.state.first_seq; seq <= Math.min(info.state.last_seq, info.state.first_seq + 31); seq++) {
            if (seq === 0) continue;
            const message = await manager.streams.getMessage('NATIVE_FIXED_LIFETIME', { seq });
            if (new TextDecoder().decode(message.data).includes(recordId)) { eventSequence = seq; return true; }
          }
          return false;
        });
      } finally { await connection.close(); }
    };
    if (fixedCapacity) {
      expect(await invokeObject('/record-create', { id: recordId })).toContain(recordId);
      await verifyEvent(); await verifyBackings('initial');
    }
    const recordPhase = async (phase: string) => {
      const state = await inspector?.read(configuration.operationId);
      phaseProofs.push({ phase, recordedAt: new Date().toISOString(),
        applicationState: state?.applicationExecution?.state,
        processes: state?.applicationExecution?.processes.map(value => ({ nodeId: value.nodeId, pid: value.pid })),
        workflows: workflowCustody.map(value => ({ implementationId: value.allocation.implementationId,
          databaseContainerId: value.databaseContainerId, engineContainerId: value.engineContainerId,
          networkIdentity: value.networkIdentity, volumeIdentity: value.volumeIdentity,
          tokenFingerprint: value.tokenFingerprint })),
      });
    };
    const invokeWorkflow = async (expected: string, phase = 'initial') => {
      if (!hatchet) return;
      const current = await snapshot(), id = randomUUID();
      const response = await fetch(new URL('/workflow-echo', current.process.healthUrl), { method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
        body: JSON.stringify({ id }), signal: AbortSignal.timeout(105000) });
      if (response.status !== 200) {
        const body = await response.text();
        const codes = [...new Set(body.match(/\b[A-Z][A-Z0-9_]{8,80}\b/g) ?? [])];
        throw new Error('LOCAL_WORKFLOW_FIXTURE_REQUEST_FAILED phase=' + phase + ' status=' + response.status + ' codes=' + codes.join(','));
      }
      expect(await response.json()).toEqual({ id, message: expected });
      await recordPhase('workflow-result:' + phase);
      console.info(JSON.stringify({ fixture: 'api-hatchet-workflow', phase, result: 'passed' }));
    };
    const verifyWorkflowRetention = async () => {
      if (!hatchet) return;
      for (const custody of workflowCustody) {
        const allocation = custody.allocation;
        expect(custody.databaseContainerId).toBeTruthy(); expect(custody.engineContainerId).toBeTruthy();
        expect(custody.networkIdentity).toBeTruthy(); expect(custody.volumeIdentity).toBeTruthy(); expect(custody.tokenFingerprint).toBeTruthy();
        expect(await docker('container', 'inspect', allocation.databaseContainerName, '--format', '{{.Id}}')).toBe(custody.databaseContainerId);
        expect(await docker('container', 'inspect', allocation.liteContainerName, '--format', '{{.Id}}')).toBe(custody.engineContainerId);
        const network: unknown = JSON.parse(await docker('network', 'inspect', allocation.networkName));
        if (!Array.isArray(network) || !object(network[0])) throw new Error('Workflow network is absent');
        expect(JSON.stringify({ id: network[0].Id, labels: network[0].Labels })).toBe(custody.networkIdentity);
        const volume: unknown = JSON.parse(await docker('volume', 'inspect', allocation.databaseVolumeName));
        if (!Array.isArray(volume) || !object(volume[0])) throw new Error('Workflow database volume is absent');
        expect(JSON.stringify({ createdAt: volume[0].CreatedAt, labels: volume[0].Labels })).toBe(custody.volumeIdentity);
        expect(createHash('sha256').update(await privateWorkflowToken(allocation)).digest('hex')).toBe(custody.tokenFingerprint);
        // Inspect only secret slot presence inside this exact owned engine; values never leave it.
        const absent = await docker('exec', custody.engineContainerId ?? '', '/bin/sh', '-c',
          'if tr "\\000" "\\n" < /proc/1/environ | grep -Eq "^(DATABASE_POSTGRES_PASSWORD|ADMIN_PASSWORD|DATABASE_URL)="; then echo secret-slots-present; exit 1; else echo secret-slots-absent; fi');
        expect(absent).toBe('secret-slots-absent');
      }
    };
    const verifySdkWorker = async () => {
      if (!hatchet) return;
      // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
      const allocation = workflowCustody[0]!.allocation;
      const token = await privateWorkflowToken(allocation);
      await wait(async () => {
        const response = await fetch(`http://127.0.0.1:${allocation.apiPort}/api/v1/tenants/${localHatchetDefaultTenantId}/worker`, {
          headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5000) });
        expect(response.status).toBe(200);
        const value: unknown = await response.json();
        if (!object(value) || !Array.isArray(value.rows)) throw new Error('Authenticated Hatchet worker inventory is malformed');
        return value.rows.some(row => object(row) && row.name === 'native-lifetime-worker' && row.status === 'ACTIVE');
      });
    };
    if (hatchet) {
      const denied = await fetch(new URL('/workflow-echo', initial.process.healthUrl), { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: randomUUID() }), signal: AbortSignal.timeout(10000) });
      expect(denied.status).toBe(401); await denied.body?.cancel();
      await verifySdkWorker(); await verifyWorkflowRetention(); await invokeWorkflow('native workflow is running');
      // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
      const before = await inspector!.read(configuration.operationId);
      const worker = before?.applicationExecution?.processes.find(value => value.nodeId.includes('workflow-worker.native-lifetime-worker'));
      if (!worker) throw new Error('API retained workflow worker identity is missing');
      const cwd = (await exec('lsof', ['-a', '-p', String(worker.pid), '-d', 'cwd', '-Fn'], { timeout: 10000 })).stdout;
      if (!cwd.split('\n').some(line => line.startsWith(`n${configuration.privateArtifactRoot}/runtime/`))) throw new Error('Workflow process cwd custody is not established');
      await recordPhase('before:worker-restart');
      ownedPids.add(worker.pid); process.kill(worker.pid, 'SIGTERM');
      await wait(async () => {
        const state = await inspector?.read(configuration.operationId);
        const replacement = state?.applicationExecution?.processes.find(value => value.nodeId === worker.nodeId);
        return state?.applicationExecution?.state === 'ready' && Boolean(replacement && replacement.pid !== worker.pid);
      });
      await captureCustody(); await verifySdkWorker(); await verifyWorkflowRetention(); await invokeWorkflow('native workflow is running', 'worker-restart');
      for (const custody of workflowCustody) for (const container of [custody.allocation.liteContainerName, custody.allocation.databaseContainerName]) {
        await recordPhase('before:' + (container === custody.allocation.liteContainerName ? 'engine-restart' : 'database-restart'));
        await docker('container', 'stop', '--time', '1', container);
        await wait(async () => (await docker('container', 'inspect', container, '--format', '{{.State.Running}}')) === 'true');
        await wait(async () => (await inspector?.read(configuration.operationId))?.applicationExecution?.state === 'ready');
        await captureCustody(); await verifySdkWorker(); await verifyWorkflowRetention(); await invokeWorkflow('native workflow is running', container === custody.allocation.liteContainerName ? 'engine-restart' : 'database-restart');
      }
    }
    if (builtWeb) {
      await verifyWeb('initial authored Vite application');
      const host = await webSnapshot();
      const request = new URL('/ping', host.process.healthUrl);
      const denied = await fetch(request, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) });
      expect(denied.status).toBe(401);
      await denied.body?.cancel();
      const allowed = await fetch(request, { method: 'POST', headers: { 'content-type': 'application/json',
        'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' }, body: '{}', signal: AbortSignal.timeout(10_000) });
      expect(allowed.status).toBe(200);
      expect(await allowed.text()).toContain('generated application is running');
      // Inject a crash, not an application-authored graceful shutdown that may
      // intentionally wait on open requests. Only this API-owned child is hit.
      process.kill(host.process.pid, 'SIGKILL');
      let lastWebRecovery = '';
      await wait(async () => {
        const state = await inspector?.read(configuration.operationId);
        const pid = state?.applicationExecution?.processes.find(value => new URL(value.healthUrl).port === String(webPort))?.pid;
        const summary = JSON.stringify({ state: state?.applicationExecution?.state, pid, applicationFailureCode });
        if (summary !== lastWebRecovery) {
          lastWebRecovery = summary;
          console.info(JSON.stringify({ fixture: 'built-web-recovery', ...JSON.parse(summary) }));
        }
        return state?.applicationExecution?.state === 'ready'
          && pid !== host.process.pid;
      });
      await verifyWeb('initial authored Vite application');
    }
    // Earlier provider recovery can replace every dependent process. Inject
    // the next fault into the currently retained API generation, not startup.
    const beforeHttpRestart = await snapshot();
    const cwd = (await exec('lsof', ['-a', '-p', String(beforeHttpRestart.process.pid), '-d', 'cwd', '-Fn'], { timeout: 10_000 })).stdout;
    if (!cwd.split('\n').some(line => line.startsWith(`n${configuration.privateArtifactRoot}/runtime/`))) {
      throw new Error('Owned generated process cwd could not be confirmed; no crash injected');
    }
    await recordPhase('before:http-graceful-restart');
    const gracefulStartedAt = performance.now();
    process.kill(beforeHttpRestart.process.pid, 'SIGTERM');
    await wait(async () => {
      try { process.kill(beforeHttpRestart.process.pid, 0); return false; }
      catch (cause) { if (object(cause) && cause.code === 'ESRCH') return true; throw cause; }
    });
    const gracefulExitMs = performance.now() - gracefulStartedAt;
    // The generated 4s fallback and parent group 5s force-kill cannot explain this exit.
    expect(gracefulExitMs).toBeLessThan(3900);
    phaseProofs.push({ phase: 'http-graceful-exit', pid: beforeHttpRestart.process.pid,
      elapsedMs: gracefulExitMs, retiredBeforeForcedDeadlines: true });
    await wait(async () => {
      const state = await inspector?.read(configuration.operationId);
      const replacement = state?.applicationExecution?.processes.find(value => value.nodeId === beforeHttpRestart.process.nodeId);
      return state?.applicationExecution?.state === 'ready'
        && Boolean(replacement && replacement.pid !== beforeHttpRestart.process.pid);
    });
    await invoke('generated application is running');
    await verifyEvent(); await verifyObject(); await verifyBackings('http-restart');
    for (const transport of [...managedVolumes, ...objectVolumes]) {
      await docker('container', 'stop', '--time', '1', transport.container);
      await wait(async () => (await docker('container', 'inspect', transport.container, '--format', '{{.State.Running}}')) === 'true');
      await wait(async () => (await inspector?.read(configuration.operationId))?.applicationExecution?.state === 'ready');
      expect(await docker('container', 'inspect', transport.container, '--format', '{{.Id}}')).toBe(transport.containerId);
      await invoke('generated application is running');
      await verifyObject();
      await verifyEvent(); await verifyBackings('provider-restart:' + transport.container);
      if (builtWeb) await verifyWeb('initial authored Vite application');
    }
    if (await docker('container', 'inspect', name, '--format', '{{.Id}}') !== containerId) throw new Error('Fixture container identity changed');
    await docker('container', 'stop', '--time', '1', name);
    await wait(async () => (await docker('container', 'inspect', name, '--format', '{{.State.Running}}')) === 'true');
    await wait(async () => (await inspector?.read(configuration.operationId))?.applicationExecution?.state === 'ready');
    await invoke('generated application is running');
    await verifyEvent(); await verifyObject(); await verifyBackings('database-restart');
    if (builtWeb) await verifyWeb('initial authored Vite application');
    if (builtWeb) {
      const before = await webSnapshot();
      const authoredBefore = await readFile(source, 'utf8');
      await buildWeb('updated web artifact without application source change');
      expect(await readFile(source, 'utf8')).toBe(authoredBefore);
      expect(await controller.updateApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
      const after = await webSnapshot();
      expect(after.process.pid).not.toBe(before.process.pid);
      expect(after.process.configurationDigest).not.toBe(before.process.configurationDigest);
      await verifyWeb('updated web artifact without application source change');
    }
    await writeFile(source, authored.replace('generated application is running', 'updated generated application is running')
      .replace('native workflow is running', 'updated native workflow is running'), { mode: 0o600 });
    expect(await controller.updateApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    await invoke('updated generated application is running');
    await verifyObject();
    await verifyEvent(); await verifyBackings('source-update');
    if (hatchet) { await captureCustody(); await verifySdkWorker(); await verifyWorkflowRetention(); await invokeWorkflow('updated native workflow is running', 'source-update'); }
    expect(await docker('container', 'inspect', name, '--format', '{{.Id}}')).toBe(containerId);
    if (await inspectVolume() !== volumeIdentity) throw new Error('Fixture volume identity changed');
    await recordPhase('before:api-teardown');
    const teardownStartedAt = performance.now();
    const terminal = await controller.stopApplication();
    phaseProofs.push({ phase: 'api-teardown-complete', elapsedMs: performance.now() - teardownStartedAt });
    expect(terminal).toMatchObject({ phase: 'blocked', applicationState: 'stopped', code: 'LOCAL_APPLICATION_STOPPED' });
    const state = await inspector.read(configuration.operationId);
    expect(state?.epoch).toBeUndefined();
    expect(state?.pending).toBeUndefined();
    expect(state?.applicationExecution?.processes).toEqual([]);
    await verifyBackings('api-teardown', true);
    expect(await docker('container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')).toBe('');
  } catch (cause) { failures.push(cause); }
  // The body has settled into failures; cleanup still always runs. Keeping its
  // terminal aggregate outside finally avoids overwriting the original cause.
  {
    const cleanupStart = failures.length;
    if (activationRequested) {
      try { await captureCustody(); } catch (cause) { failures.push(cause); }
    }
    try { await controller?.close(); } catch (cause) { failures.push(cause); }
    if (activationRequested) {
      // The manifest is removed when the application stops.
      try { await lstat(join(configuration.stateRoot, 'process-manifest.json')); failures.push(new Error('Process manifest remains after API teardown')); }
      catch (cause) { if (!object(cause) || cause.code !== 'ENOENT') failures.push(cause); }
    }
    if (!fixedCapacity) inspector?.close();
    for (const transport of [...managedVolumes, ...objectVolumes]) {
      try {
        if (await docker('container', 'ls', '--all', '--filter', `name=^/${transport.container}$`, '--format', '{{.ID}}')) throw new Error('Managed fixture container remains after API teardown');
        if (fixedCapacity && objectVolumes.includes(transport)) {
          expect(await docker('volume', 'ls', '--filter', `name=^${transport.name}$`, '--format', '{{.Name}}')).toBe('');
          continue;
        }
        const values: unknown = JSON.parse(await docker('volume', 'inspect', transport.name));
        if (!Array.isArray(values) || !object(values[0])
          || JSON.stringify({ createdAt: values[0].CreatedAt, labels: values[0].Labels }) !== transport.identity) throw new Error('Managed fixture volume identity changed');
        await docker('volume', 'rm', transport.name);
      } catch (cause) { failures.push(cause); }
    }
    for (const custody of workflowCustody) {
      try {
        const allocation = custody.allocation;
        for (const container of [allocation.liteContainerName, allocation.databaseContainerName]) {
          if (await docker('container', 'ls', '--all', '--filter', `name=^/${container}$`, '--format', '{{.ID}}')) throw new Error('Owned workflow container remains after API teardown');
        }
        if (await docker('network', 'ls', '--filter', `name=^${allocation.networkName}$`, '--format', '{{.ID}}')) throw new Error('Owned workflow network remains after API teardown');
        const present = await docker('volume', 'ls', '--filter', `name=^${allocation.databaseVolumeName}$`, '--format', '{{.Name}}');
        if (present) {
          if (!custody.volumeIdentity) throw new Error('Workflow volume custody was never established; cleanup refused');
          const values: unknown = JSON.parse(await docker('volume', 'inspect', allocation.databaseVolumeName));
          if (!Array.isArray(values) || !object(values[0]) || JSON.stringify({ createdAt: values[0].CreatedAt, labels: values[0].Labels }) !== custody.volumeIdentity) throw new Error('Workflow database volume identity changed; cleanup refused');
          await docker('volume', 'rm', allocation.databaseVolumeName);
          expect(await docker('volume', 'ls', '--filter', `name=^${allocation.databaseVolumeName}$`, '--format', '{{.Name}}')).toBe('');
        }
      } catch (cause) { failures.push(cause); }
    }
    // The application contract retains volumes. This opt-in test alone owns
    // and authorizes removal of its exact fresh fixture, never a shared prune.
    if (volumeIdentity) {
      try {
        if (await inspectVolume() !== volumeIdentity) throw new Error('Fixture volume identity changed; removal refused');
        if (await docker('container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')) {
          throw new Error('Owned Alchemy container remains; volume removal refused');
        }
        await docker('volume', 'rm', volumeName);
        expect(await docker('volume', 'ls', '--filter', `name=^${volumeName}$`, '--format', '{{.Name}}')).toBe('');
      } catch (cause) { failures.push(cause); }
    }
    if (activationRequested) {
      try {
        if (await docker('container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')) {
          throw new Error('Fixture container remains after API teardown');
        }
        if (await docker('volume', 'ls', '--filter', `name=^${volumeName}$`, '--format', '{{.Name}}')) {
          throw new Error('Fixture volume remains; exact identity cleanup required');
        }
        const cwd = (await exec('lsof', ['-Fpcn', '-d', 'cwd'], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
        if (cwd.split('\n').some(line => line.startsWith(`n${configuration.privateArtifactRoot}/runtime/`))) {
          throw new Error('An owned runtime cwd remains after API teardown');
        }
        for (const pid of ownedPids) {
          try { process.kill(pid, 0); }
          catch (cause) {
            if (object(cause) && cause.code === 'ESRCH') continue;
            throw cause;
          }
          throw new Error(`Owned process ${pid} has not been proven absent`);
        }
      } catch (cause) { failures.push(cause); }
    }
    if (fixedCapacity && activationRequested) {
      try { await verifyBackings('before-fixture-removal', true); } catch (cause) { failures.push(cause); }
    }
    if (fixedCapacity) {
      try { inspector?.close(); } catch (cause) { failures.push(cause); }
    }
    try {
      sourceStateEnd = await readNativeSourceEvidence(repositoryRoot);
      sourceDrift = !sameNativeSourceEvidence(sourceStateStart, sourceStateEnd);
      if (sourceDrift) throw new Error('NATIVE_SOURCE_DRIFT_DURING_LIFETIME_QUALIFICATION');
    } catch (cause) { failures.push(cause); }
    if (!failures.length) {
      try { await rm(root, { recursive: true }); await rm(sourceRoot, { recursive: true }); }
      catch (cause) { failures.push(cause); }
    }
    console.info(JSON.stringify({ fixture: 'local-native-application', cleanup: failures.length === cleanupStart ? 'retired' : 'unknown',
      root, container: name, volume: volumeName, pids: [...ownedPids] }));
    if (liveReceiptPath) await writeFile(liveReceiptPath, JSON.stringify({
      root, sourceRoot, sourceBinding: { start: sourceStateStart, end: sourceStateEnd ?? null, drift: sourceDrift },
      application: applicationName, context, managed, container: name, volume: volumeName,
      builtWeb, objects, hatchet, firstDispatchOnly, noCallerChild, layoutLive, fixedCapacity, catalogWait, closedQueryPort, applicationFailureCode, eventSequence,
      objectEvidence: objects ? { key: 'lifetime-proof', marker: objectMarker, verifiedReads: verifiedObjectReads } : undefined,
      backingCustody: backingCustody.map(value => ({ kind: value.kind, implementationId: value.implementationId,
        backing: value.backing, volumeName: value.volumeName, containerName: value.containerName,
        fileIdentity: value.fileIdentity, directoryIdentity: value.directoryIdentity, imageUUID: value.imageUUID })), phaseProofs, workflows: workflowCustody, objectStores: objectVolumes,
      volumeIdentity, transports: managedVolumes, pids: [...ownedPids], cleanup: failures.length === cleanupStart ? 'retired' : 'unknown',
      passed: failures.length === 0,
    }, null, 2), { flag: 'wx', mode: 0o600 });
    // Failed fixtures remain intact for exact owner custody/diagnosis.
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Native application lifecycle and cleanup failed.', { cause: failures[0] });
  }
}, hatchet || fixedCapacity ? 600_000 : builtWeb ? 300_000 : 180_000);
