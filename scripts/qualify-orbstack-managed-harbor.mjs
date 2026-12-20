/**
 * Opt-in physical Harbor qualification. A ready typed TypeKro Harbor installation,
 * administrator Secret and reachable blob store are the prerequisites. The selected Archimancy
 * provider creates a disposable private project and purpose-scoped robots;
 * the Alchemy artifact provider publishes an immutable image, and the node
 * pulls that digest with the generated pull Secret. No project or robot is
 * configured by hand.
 * A direct TypeKro installation may be injected through the non-secret
 * ARCHIMANCY_HARBOR_DIRECT_INSTALLATION test binding; its live HelmRelease,
 * Service, storage endpoint and Secret reference are checked before effects.
 * A supplied registryOrigin selects the fixture's reachable publisher host;
 * its HTTP port must match the selected NodePort. Without that field the
 * existing single-node InternalIP route is retained. The pull alias remains
 * node-local and refers to the same selected installation.
 * ARCHIMANCY_HARBOR_PROBE_INJECT_BUILD_FAILURE=1 exercises cleanup after a
 * graph-owned Namespace and Harbor project exist but artifact build fails.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type } from 'arktype';
import { CoreV1Api, KubeConfig } from '@kubernetes/client-node';
import { kubernetesComposition, simple } from 'typekro';
import { app, applicationGraphFor, ContainerRegistry, HarborInstallation, KubernetesCluster } from '../packages/archimancy/dist/index.js';
import {
  applicationAlchemyArtifactRegistry,
  createGeneratedApplicationAlchemyDeployment,
} from '../packages/cli/dist/application-alchemy-deployment.js';
import { resolveDeploymentContainerRegistry } from '../packages/cli/dist/application-deployment-registry.js';
import { applicationDeploymentGraphForImplementationPlan, compileApplicationDeploymentGraph } from '../packages/deployment-compiler/dist/index.js';
import { digestApplicationDeploymentValue } from '../packages/deployment-contract/dist/index.js';
import { trustedHarborProbeNamespaceUid } from './harbor-probe-namespace-state.mjs';
import { harborProbePublisherHost } from './harbor-probe-publisher.mjs';

const context = process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack';
const id = randomUUID().slice(0, 8);
const namespace = `archimancy-harbor-probe-${id}`;
const projectName = namespace;
const imageName = 'registry-readback';
const marker = `managed-harbor-${id}`;
const dockerfile = 'FROM busybox@sha256:9db7b59979c38555a39def84a31fb98b5296952f9e3afd4f6f11f05b07adfab0\n'
  + (process.env.ARCHIMANCY_HARBOR_PROBE_INJECT_BUILD_FAILURE === '1' ? 'RUN false\n' : '')
  + 'COPY marker.txt /marker.txt\nCMD ["sh", "-c", "cat /marker.txt"]\n';
const sourceDigest = `sha256:${createHash('sha256').update(dockerfile).update(marker).digest('hex')}`;

function kubectl(...args) {
  return execFileSync('kubectl', ['--context', context, ...args], {
    encoding: 'utf8', timeout: 90_000,
  }).trim();
}

const directInstallation = process.env.ARCHIMANCY_HARBOR_DIRECT_INSTALLATION
  ? JSON.parse(process.env.ARCHIMANCY_HARBOR_DIRECT_INSTALLATION) : undefined;
const ownedSpec = process.env.ARCHIMANCY_HARBOR_OWNED_SPEC
  ? JSON.parse(process.env.ARCHIMANCY_HARBOR_OWNED_SPEC) : undefined;
if (directInstallation && ownedSpec) {
  throw new Error('Select exactly one external or TypeKro-owned Harbor installation.');
}
let selectedInstallation;
if (ownedSpec) {
  const { name, namespace, exposure, adminPasswordSecret, storage } = ownedSpec;
  if (typeof name !== 'string' || !name || typeof namespace !== 'string' || !namespace
    || exposure?.type !== 'nodePort' || exposure?.tls?.enabled !== false
    || !Number.isInteger(exposure?.nodePort?.http)
    || typeof exposure?.externalUrl !== 'string' || !exposure.externalUrl
    || typeof adminPasswordSecret?.name !== 'string' || !adminPasswordSecret.name
    || typeof storage?.regionEndpoint !== 'string' || !storage.regionEndpoint) {
    throw new Error('The selected TypeKro-owned Harbor installation has incomplete typed dependencies.');
  }
  selectedInstallation = { name, harborNamespace: namespace, nodePort: exposure.nodePort.http,
    adminSecret: adminPasswordSecret.name,
    adminSecretKey: adminPasswordSecret.key ?? 'HARBOR_ADMIN_PASSWORD',
    storageEndpoint: storage.regionEndpoint };
} else if (directInstallation) {
  const { name, namespace, nodePort, adminPasswordSecret, storageEndpoint } = directInstallation;
  if (typeof name !== 'string' || !name || typeof namespace !== 'string' || !namespace
    || !Number.isInteger(nodePort) || typeof adminPasswordSecret !== 'string'
    || !adminPasswordSecret || typeof storageEndpoint !== 'string' || !storageEndpoint) {
    throw new Error('The direct Harbor installation binding is incomplete.');
  }
  const release = JSON.parse(kubectl('get', 'helmrelease', name, '-n', namespace, '-o', 'json'));
  const ready = release.status?.conditions?.find((condition) => condition.type === 'Ready');
  if (!release.metadata?.uid || !release.metadata?.generation || ready?.status !== 'True'
    || ready.observedGeneration !== release.metadata.generation) {
    throw new Error('The selected direct Harbor HelmRelease is not ready at its current generation.');
  }
  selectedInstallation = { name, harborNamespace: namespace, nodePort,
    adminSecret: adminPasswordSecret, adminSecretKey: 'HARBOR_ADMIN_PASSWORD', storageEndpoint };
} else {
  const requestedInstallationName = process.env.ARCHIMANCY_HARBOR_INSTALLATION_NAME;
  const requestedInstallationNamespace = process.env.ARCHIMANCY_HARBOR_INSTALLATION_NAMESPACE;
  if (Boolean(requestedInstallationName) !== Boolean(requestedInstallationNamespace)) {
    throw new Error('Managed Harbor probe requires both installation name and control namespace when selecting an installation.');
  }
  const installations = JSON.parse(kubectl('get', 'harborlocalinstallations', '-A', '-o', 'json')).items ?? [];
  const selectedInstallations = installations.filter((candidate) =>
    !requestedInstallationName || (candidate.metadata?.name === requestedInstallationName
      && candidate.metadata?.namespace === requestedInstallationNamespace));
  if (selectedInstallations.length !== 1) {
    throw new Error(`Managed Harbor probe requires exactly one selected HarborLocalInstallation; found ${selectedInstallations.length}.`);
  }
  const installation = selectedInstallations[0];
  const ready = installation.status?.conditions?.find((condition) => condition.type === 'Ready');
  if (!installation.metadata?.uid || !installation.spec?.namespace || !installation.spec?.name
    || !installation.spec?.adminPasswordSecret?.name
    || installation.spec?.profile !== 'local-development' || installation.spec?.exposure?.type !== 'nodePort'
    || installation.spec?.exposure?.tls?.enabled !== false || installation.spec?.storage?.secure !== false
    || installation.status?.ready !== true || ready?.status !== 'True'
    || ready.observedGeneration !== installation.metadata.generation) {
    throw new Error('The selected HarborLocalInstallation has no complete ready namespace or administrator Secret binding.');
  }
  selectedInstallation = { name: installation.spec.name, harborNamespace: installation.spec.namespace,
    nodePort: installation.spec.exposure.nodePort?.http,
    adminSecret: installation.spec.adminPasswordSecret.name,
    adminSecretKey: installation.spec.adminPasswordSecret.key ?? 'HARBOR_ADMIN_PASSWORD',
    storageEndpoint: installation.spec.storage?.regionEndpoint };
}
const { name: installationName, harborNamespace, nodePort, adminSecret, adminSecretKey,
  storageEndpoint } = selectedInstallation;
if (!Number.isInteger(nodePort)) throw new Error('The selected Harbor installation has no HTTP NodePort.');
function startDisposableHostForward() {
  if (!ownedSpec || process.env.ARCHIMANCY_HARBOR_TEST_PORT_FORWARD !== 'true') {
    return { stop: async () => {} };
  }
  const url = new URL(ownedSpec.exposure.externalUrl);
  if (url.protocol !== 'http:' || !url.port || !/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(url.hostname)) {
    throw new Error('The disposable owned Harbor forward requires an explicit HTTP IPv4 host endpoint and port.');
  }
  let stopped = false;
  let child;
  const task = (async () => {
    while (!stopped) {
      let service;
      try {
        const services = JSON.parse(kubectl('get', 'services', '-n', harborNamespace,
          '-l', `app.kubernetes.io/instance=${installationName}`, '-o', 'json')).items ?? [];
        service = services.find((candidate) => candidate.spec?.type === 'NodePort'
          && candidate.spec?.ports?.some((candidatePort) => candidatePort.port === 80
            && candidatePort.nodePort === nodePort))?.metadata?.name;
      } catch { /* The graph has not created the installation yet. */ }
      if (service) {
        child = spawn('kubectl', ['--context', context, 'port-forward', '-n', harborNamespace,
          `service/${service}`, `${url.port}:80`, '--address', url.hostname], { stdio: 'ignore' });
        console.log(`Disposable Harbor host forward: ${url.hostname}:${url.port} -> ${service}:80`);
        await new Promise((resolve) => {
          child.once('error', resolve);
          child.once('exit', resolve);
        });
        child = undefined;
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  return { async stop() {
    stopped = true;
    child?.kill('SIGTERM');
    await task;
  } };
}
kubectl('get', 'secret', adminSecret, '-n', harborNamespace, '-o', 'name');
let harborService;
if (!ownedSpec) {
  const services = JSON.parse(kubectl('get', 'services', '-n', harborNamespace,
    '-l', `app.kubernetes.io/instance=${installationName}`, '-o', 'json')).items ?? [];
  const endpoints = services.filter((candidate) => candidate.spec?.type === 'NodePort'
    && candidate.spec?.ports?.some((port) => port.port === 80
      && port.nodePort === nodePort));
  if (endpoints.length !== 1) throw new Error('The selected Harbor installation requires one HTTP NodePort service.');
  harborService = endpoints[0].metadata.name;
}
const port = nodePort;
// A Harbor API ping can succeed while its blob store is unreachable. Verify
// the selected in-cluster storage service before creating a project. Rook RGW
// also requires a Ready CephObjectStore; a generic injected S3 service does not.
if (typeof storageEndpoint !== 'string') {
  throw new Error('The selected Harbor installation has no typed object-storage endpoint.');
}
const storageUrl = new URL(storageEndpoint);
if (storageUrl.protocol !== 'http:') throw new Error('The selected local Harbor storage endpoint must use HTTP.');
const storageService = /^([^.]+)\.([^.]+)\.svc(?:\.cluster\.local)?$/u.exec(storageUrl.hostname);
if (storageService) {
  const [, serviceName, storageNamespace] = storageService;
  try {
    kubectl('get', 'service', serviceName, '-n', storageNamespace, '-o', 'name');
    const endpoints = JSON.parse(kubectl('get', 'endpoints', serviceName, '-n', storageNamespace, '-o', 'json'));
    if (!endpoints.subsets?.some((subset) => subset.addresses?.length > 0)) {
      throw new Error('Storage service has no ready endpoints.');
    }
    const rookStore = /^rook-ceph-rgw-(.+)$/u.exec(serviceName);
    if (rookStore) {
      const objectStore = JSON.parse(kubectl('get', 'cephobjectstore', rookStore[1], '-n', storageNamespace, '-o', 'json'));
      if (objectStore.status?.phase !== 'Ready') throw new Error('CephObjectStore is not Ready.');
    }
  } catch {
    throw new Error(`Harbor blob storage is unavailable: ${storageNamespace}/${serviceName} must be ready before image publication.`);
  }
}
const nodes = JSON.parse(kubectl('get', 'nodes', '-o', 'json')).items ?? [];
const nodeAddresses = nodes.map((node) => node.status?.addresses?.find((address) =>
  address.type === 'InternalIP' && /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(address.address))?.address);
if (nodeAddresses.length !== 1 || !nodeAddresses[0]) {
  throw new Error('Managed Harbor probe requires one selected IPv4 Kubernetes node.');
}
const builderHost = harborProbePublisherHost(
  ownedSpec?.exposure?.externalUrl ?? directInstallation?.registryOrigin,
  port, nodeAddresses[0],
);
if (!ownedSpec) {
  execFileSync('docker', ['run', '--rm', 'busybox:1.37.0', 'wget', '-qO-',
    `http://${builderHost}:${port}/api/v2.0/ping`], { encoding: 'utf8', timeout: 30_000 });
}
const harborInstallation = ownedSpec
  ? HarborInstallation.typekro(ownedSpec)
  : HarborInstallation.external({
    cluster: KubernetesCluster.current({ namespace: harborNamespace }),
    endpoint: ContainerRegistry.nodePort({ namespace: harborNamespace,
      service: harborService, port, protocol: 'http',
      publishHost: builderHost, pullHost: '127.0.0.1' }),
    adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: harborNamespace,
      name: adminSecret, username: 'admin', passwordKey: adminSecretKey },
    tls: { plainHttp: true },
  });
const registry = ContainerRegistry.harbor({
  installation: harborInstallation,
  project: projectName,
  ...(ownedSpec ? { pullHost: '127.0.0.1' } : {}),
  tls: { plainHttp: true },
  management: {
    secretNamespace: namespace,
    pushRobotName: `${id}-push`,
    pullRobotName: `${id}-pull`,
    projectLifecycle: { deletionPolicy: 'delete', purgeRepositories: true },
  },
});
const application = app(`harbor-probe-${id}`);
application.profile('harbor', (profile) => {
  profile.provide(HarborInstallation, harborInstallation);
  profile.provide(ContainerRegistry, registry);
});
const plan = application.implementationPlan('harbor');
const authoredGraph = applicationGraphFor(application.composition);
const selectedGraph = applicationDeploymentGraphForImplementationPlan(authoredGraph, plan);
const selected = selectedGraph.nodes.filter((node) => node.kind === 'provider' && node.interface === 'ContainerRegistry');
if (selected.length !== 1 || selected[0].implementation !== 'harbor-container-registry'
  || selected[0].config?.assemblyBinding?.profile !== 'harbor') {
  throw new Error('The Harbor profile did not retain one concrete selected binding.');
}
if (ownedSpec && selectedGraph.nodes.filter((node) => node.kind === 'provider'
  && node.interface === 'HarborInstallation' && node.implementation === 'typekro-harbor-installation').length !== 1) {
  throw new Error('The selected graph did not retain one TypeKro-owned Harbor installation.');
}
const directory = await mkdtemp(join(tmpdir(), 'archimancy-managed-harbor-'));
try {
const graphPath = join(directory, 'application-graph.json');
const bundlePath = join(directory, 'bundle.json');
await writeFile(graphPath, JSON.stringify(selectedGraph));
await writeFile(bundlePath, JSON.stringify({ spec: { applicationGraph: { path: graphPath } } }));
const resolved = await resolveDeploymentContainerRegistry(bundlePath, context, {}, {
  cwd: directory, stdout: (message) => console.log(message),
});
if (!resolved.remote || resolved.provider.kind !== 'harbor-container-registry') {
  throw new Error('The selected Harbor binding did not resolve to a remote registry.');
}
const artifactRegistry = applicationAlchemyArtifactRegistry(resolved, context);
if (artifactRegistry.type !== 'harbor' || artifactRegistry.project !== projectName) {
  throw new Error('Alchemy artifact registry did not retain the selected Harbor project.');
}

const applicationName = `harbor-probe-${id}`;
const definition = {
  name: applicationName,
  apiVersion: 'testing.archimancy.com/v1alpha1',
  kind: 'HarborProbe',
  spec: type({ name: 'string' }),
  status: type({ ready: 'boolean' }),
};
const source = kubernetesComposition(definition, (spec) => {
  simple.ConfigMap({ id: 'applicationConfig', name: spec.name, namespace,
    data: { selectedRegistry: projectName } });
  return { ready: true };
});
Object.defineProperty(source, '__archimancyTypeKroDefinition', {
  value: definition, enumerable: false,
});
const compiled = compileApplicationDeploymentGraph({
  graph: selectedGraph,
  implementationPlan: plan,
  sourceGraphDigest: digestApplicationDeploymentValue(authoredGraph),
  compilerVersion: '0.1.0',
  identity: {
    connection: { provider: 'kubernetes', cluster: context,
      digest: digestApplicationDeploymentValue({ provider: 'kubernetes', context }) },
    application: applicationName,
    controlPlaneNamespace: namespace,
    instance: applicationName,
    profile: 'harbor',
  },
  strategy: 'direct',
  installationSpec: { name: applicationName, profile: 'harbor' },
  artifacts: [{
    id: `artifact.${projectName}`, artifactType: 'containerImage', name: imageName,
    sourceDigest, sourceDescriptor: { contextPath: directory,
      dockerfilePath: join(directory, 'Dockerfile') },
    logicalReference: `archimancy/${imageName}:source`,
  }],
  materializedComposition: { resources: [{ id: 'applicationConfig', template: {
    apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: applicationName, namespace },
    data: { selectedRegistry: projectName, image: `archimancy/${imageName}:source` },
  } }], status: { ready: true } },
}).graph;
const deploymentGraphPath = join(directory, 'application-deployment-graph.json');
await writeFile(deploymentGraphPath, JSON.stringify(compiled));
await writeFile(join(directory, 'Dockerfile'), dockerfile);
await writeFile(join(directory, 'marker.txt'), marker);
let deploymentAttempted = false;
let deployment;
let deploymentPlan;
let namespaceUid;
let podCreated = false;
let taggedReference;
let operationError;
let hostForward;
try {
  if (kubectl('get', 'namespace', namespace, '--ignore-not-found', '-o', 'name')) {
    throw new Error(`The selected Harbor probe namespace ${namespace} already exists.`);
  }
  deployment = await createGeneratedApplicationAlchemyDeployment({
    graphPath: deploymentGraphPath, source, spec: { name: applicationName },
    context, registry: resolved, projectRoot: directory,
  });
  deploymentPlan = await deployment.plan();
  for (const resourceType of ['TypeKro.KroResource', 'Archimancy.HarborProject', 'Archimancy.ContainerArtifact']) {
    if (!deploymentPlan.changes.some((change) => change.type === resourceType)) {
      throw new Error(`The selected Harbor deployment plan has no ${resourceType}.`);
    }
  }
  if (ownedSpec && !compiled.nodes.some((node) => node.kind === 'kubernetesDirect'
    && node.provider.interface === 'HarborInstallation'
    && node.spec.compositionId === 'harbor-local-installation')) {
    throw new Error('The selected deployment graph has no owned TypeKro Harbor installation.');
  }
  deploymentAttempted = true;
  hostForward = startDisposableHostForward();
  const applied = await deployment.apply();
  if (ownedSpec) {
    const release = JSON.parse(kubectl('get', 'helmrelease', installationName,
      '-n', harborNamespace, '-o', 'json'));
    const ready = release.status?.conditions?.find((condition) => condition.type === 'Ready');
    if (!release.metadata?.uid || ready?.status !== 'True'
      || release.status?.observedGeneration < release.metadata.generation) {
      throw new Error('The graph-owned Harbor installation is not ready at its current generation.');
    }
    const services = JSON.parse(kubectl('get', 'services', '-n', harborNamespace,
      '-l', `app.kubernetes.io/instance=${installationName}`, '-o', 'json')).items ?? [];
    if (services.filter((candidate) => candidate.spec?.type === 'NodePort'
      && candidate.spec?.ports?.some((candidatePort) => candidatePort.port === 80
        && candidatePort.nodePort === port)).length !== 1) {
      throw new Error('The graph-owned Harbor installation has no selected HTTP NodePort service.');
    }
    execFileSync('docker', ['run', '--rm', 'busybox:1.37.0', 'wget', '-qO-',
      `${ownedSpec.exposure.externalUrl}/api/v2.0/ping`], { encoding: 'utf8', timeout: 30_000 });
  }
  const liveNamespace = JSON.parse(kubectl('get', 'namespace', namespace, '-o', 'json'));
  namespaceUid = liveNamespace.metadata?.uid;
  if (typeof namespaceUid !== 'string' || !namespaceUid) {
    throw new Error('The selected graph did not create a UID-identified probe namespace.');
  }
  const artifact = applied.artifacts.find((candidate) => candidate.deploymentNodeId === `artifact.${projectName}`);
  if (!artifact || applied.transaction !== 'applied') {
    throw new Error('The selected Harbor deployment did not return its published artifact.');
  }
  taggedReference = artifact.taggedReference;
  if (!artifact.pushed || !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? '')
    || !artifact.publishedImmutableReference.endsWith(`@${artifact.digest}`)
    || !artifact.immutableReference.endsWith(`@${artifact.digest}`)
    || !artifact.immutableReference.startsWith(`${new URL(resolved.pullOrigin).host}/`)) {
    throw new Error('The selected Harbor artifact lacks a verified immutable remote digest.');
  }
  const pod = { apiVersion: 'v1', kind: 'Pod',
    metadata: { namespace, name: 'harbor-image-readback' },
    spec: { restartPolicy: 'Never', imagePullSecrets: [{ name: registry.pullSecret.name }],
      containers: [{ name: 'readback', image: artifact.immutableReference,
        imagePullPolicy: 'Always' }] } };
  execFileSync('kubectl', ['--context', context, 'create', '-f', '-'], {
    input: JSON.stringify(pod), encoding: 'utf8', timeout: 30_000,
  });
  podCreated = true;
  let observed;
  let pullFailure;
  for (let attempt = 0; attempt < 90; attempt++) {
    observed = JSON.parse(kubectl('get', 'pod', 'harbor-image-readback', '-n', namespace, '-o', 'json'));
    if (['Succeeded', 'Failed'].includes(observed.status?.phase)) break;
    const waiting = observed.status?.containerStatuses?.[0]?.state?.waiting;
    if (['ErrImagePull', 'ImagePullBackOff'].includes(waiting?.reason) && waiting?.message) {
      pullFailure = waiting.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (observed?.status?.phase !== 'Succeeded') {
    throw new Error(`Harbor node pull did not complete: ${observed?.status?.phase ?? 'unknown'}; ${pullFailure ?? 'no pull error reported'}`);
  }
  const output = kubectl('logs', 'harbor-image-readback', '-n', namespace);
  const imageId = observed.status?.containerStatuses?.[0]?.imageID;
  if (output !== marker || typeof imageId !== 'string' || !imageId.includes(artifact.digest)) {
    throw new Error(`Harbor node pull did not match the published payload and digest: ${imageId ?? '<missing>'}`);
  }
  console.log(JSON.stringify({ context, project: projectName, namespace, sourceDigest,
    immutableReference: artifact.publishedImmutableReference, digest: artifact.digest,
    imageId, output, deploymentPlanIdentity: deploymentPlan.planIdentityDigest }));
} catch (cause) {
  operationError = cause;
} finally {
  let cleanupError;
  if (podCreated) {
    try { kubectl('delete', 'pod', 'harbor-image-readback', '-n', namespace, '--wait=true', '--timeout=90s'); }
    catch (cause) { cleanupError = cause; }
  }
  if (deploymentAttempted) {
    try {
      const observedAfterApplyUid = namespaceUid;
      namespaceUid = undefined;
      const observedNamespace = kubectl('get', 'namespace', namespace, '--ignore-not-found', '-o', 'json');
      if (observedNamespace) {
        const liveNamespace = JSON.parse(observedNamespace);
        const ownedUid = await trustedHarborProbeNamespaceUid({
          directory, deploymentPlan, namespace, liveNamespace, observedAfterApplyUid,
        });
        if (!ownedUid) {
          cleanupError ??= new Error('The Harbor probe Namespace UID is not owned by this Alchemy deployment.');
        } else {
          namespaceUid = ownedUid;
        }
      }
    } catch (cause) { cleanupError ??= cause; }
  }
  if (deploymentAttempted) {
    try { await deployment.destroy(); }
    catch (cause) { cleanupError ??= cause; }
  }
  if (namespaceUid && !cleanupError) {
    try {
      const kubeConfig = new KubeConfig();
      kubeConfig.loadFromDefault();
      kubeConfig.setCurrentContext(context);
      const core = kubeConfig.makeApiClient(CoreV1Api);
      await core.deleteNamespace({ name: namespace, body: { preconditions: { uid: namespaceUid } } });
      execFileSync('kubectl', ['--context', context, 'wait', '--for=delete',
        `namespace/${namespace}`, '--timeout=90s'], { encoding: 'utf8', timeout: 100_000 });
    } catch (cause) { cleanupError = cause; }
  }
  if (taggedReference) {
    try { execFileSync('docker', ['image', 'rm', '-f', taggedReference], { stdio: 'ignore', timeout: 30_000 }); }
    catch { /* Remote digest and project lifecycle remain the acceptance authority. */ }
  }
  if (cleanupError) operationError = operationError
    ? new AggregateError([operationError, cleanupError], 'Harbor qualification and cleanup failed')
    : cleanupError;
  await hostForward?.stop();
}
if (operationError) throw operationError;
} finally {
  await rm(directory, { recursive: true, force: true });
}
