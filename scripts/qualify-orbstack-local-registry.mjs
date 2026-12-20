/**
 * Opt-in physical qualification of the selected local registry and OrbStack
 * image store. The probe authors its own disposable ContainerRegistry.local()
 * profile and checks image build, node execution and cleanup without a bundle.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, ContainerRegistry } from '../packages/archimancy/dist/index.js';
import { applicationDeploymentGraphForImplementationPlan } from '../packages/deployment-compiler/dist/index.js';
import {
  applicationAlchemyArtifactRegistry,
} from '../packages/cli/dist/application-alchemy-deployment.js';
import {
  readGeneratedApplicationGraph,
  resolveDeploymentContainerRegistry,
} from '../packages/cli/dist/application-deployment-registry.js';
import {
  ApplicationContainerArtifact,
  applicationContainerArtifactProvider,
} from '../packages/deployment-provider-oci/dist/index.js';

const packageRequire = createRequire(new URL('../packages/deployment-provider-oci/package.json', import.meta.url));
// static-import-exception: use the OCI provider's own Alchemy test harness instance to preserve its resource/layer realm.
const Test = await import(new URL('../packages/deployment-provider-oci/node_modules/alchemy/lib/Test/Core.js', import.meta.url));
// static-import-exception: resolve Effect from the selected OCI provider package, not a potentially different root instance.
const Effect = await import(packageRequire.resolve('effect/Effect'));

const context = process.env.ARCHIMANCY_LOCAL_REGISTRY_CONTEXT ?? 'orbstack';
const profile = 'local';
const id = randomUUID().slice(0, 8);
const namespace = `archimancy-registry-probe-${id}`;
const imageName = `archimancy-registry-probe-${id}`;
const marker = `selected-registry-${id}`;
const dockerfile = 'FROM busybox@sha256:9db7b59979c38555a39def84a31fb98b5296952f9e3afd4f6f11f05b07adfab0\nCOPY marker.txt /marker.txt\nCMD ["sh", "-c", "cat /marker.txt"]\n';
const sourceDigest = `sha256:${createHash('sha256').update(dockerfile).update(marker).digest('hex')}`;

function kubectl(...args) {
  return execFileSync('kubectl', ['--context', context, ...args], { encoding: 'utf8', timeout: 60_000 }).trim();
}
const provider = applicationContainerArtifactProvider();
const scratch = Test.scratchStack({ providers: provider, stage: 'test' }, `archimancy-registry-probe-${id}`);
const directory = await mkdtemp(join(tmpdir(), 'archimancy-registry-probe-'));
let taggedReference;
let createdNamespace = false;
try {
  const application = app(`local-registry-probe-${id}`);
  application.profile(profile, (selectedProfile) => {
    selectedProfile.provide(ContainerRegistry, ContainerRegistry.local());
  });
  const selectedGraph = applicationDeploymentGraphForImplementationPlan(
    applicationGraphFor(application.composition), application.implementationPlan(profile));
  const graphPath = join(directory, 'application-graph.json');
  const bundlePath = join(directory, 'bundle.json');
  await writeFile(graphPath, JSON.stringify(selectedGraph));
  await writeFile(bundlePath, JSON.stringify({ spec: { applicationGraph: { path: graphPath } } }));
  const graph = await readGeneratedApplicationGraph(bundlePath, directory);
  const selected = graph.nodes.filter((node) => node.kind === 'provider' && node.interface === 'ContainerRegistry');
  if (selected.length !== 1 || selected[0].implementation !== 'orbstack-container-registry'
    || selected[0].config?.assemblyBinding?.profile !== profile
    || !String(selected[0].config.assemblyBinding.implementationId).includes('ContainerRegistry.local')) {
    throw new Error('Generated graph lacks one explicit selected ContainerRegistry.local() binding.');
  }
  const resolved = await resolveDeploymentContainerRegistry(bundlePath, context, { profile }, {
    cwd: directory,
    stdout: (message) => console.log(message),
  });
  if (resolved.remote || resolved.provider.kind !== 'orbstack-container-registry') {
    throw new Error('Selected registry is not the OrbStack local provider.');
  }
  const registry = applicationAlchemyArtifactRegistry(resolved, context);
  await writeFile(join(directory, 'Dockerfile'), dockerfile);
  await writeFile(join(directory, 'marker.txt'), marker);
  const artifact = await Test.run(scratch.deploy(Effect.gen(function* () {
    return yield* ApplicationContainerArtifact(`artifact.${imageName}`, {
      deploymentNodeId: `artifact.${imageName}`,
      sourceDigest,
      context: directory,
      dockerfile: 'Dockerfile',
      imageName,
      tag: `sha-${sourceDigest.slice(7, 19)}`,
      registry,
    });
  })), { providers: provider });
  taggedReference = artifact.taggedReference;
  if (artifact.pushed || !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? '')) {
    throw new Error('Local artifact did not return a retained Docker image digest.');
  }
  kubectl('create', 'namespace', namespace);
  createdNamespace = true;
  const pod = {
    apiVersion: 'v1', kind: 'Pod', metadata: { name: 'image-readback', namespace },
    spec: { restartPolicy: 'Never', containers: [{ name: 'image-readback',
      image: taggedReference, imagePullPolicy: 'IfNotPresent' }] },
  };
  execFileSync('kubectl', ['--context', context, 'apply', '-f', '-'], {
    input: JSON.stringify(pod), encoding: 'utf8', timeout: 30_000,
  });
  let phase = '';
  let observed;
  for (let attempt = 0; attempt < 60; attempt++) {
    observed = JSON.parse(kubectl('get', 'pod', 'image-readback', '-n', namespace, '-o', 'json'));
    phase = observed.status?.phase ?? '';
    if (phase === 'Succeeded' || phase === 'Failed') break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (phase !== 'Succeeded') {
    throw new Error(`OrbStack Pod did not finish from selected local image: ${phase}`);
  }
  const output = kubectl('logs', 'image-readback', '-n', namespace);
  if (output !== marker) throw new Error('Pod output did not match built artifact payload.');
  const imageId = observed.status?.containerStatuses?.[0]?.imageID;
  if (typeof imageId !== 'string' || !imageId.includes(artifact.digest)) {
    throw new Error(`Pod image identity does not match built Docker digest: ${imageId ?? '<missing>'}`);
  }
  console.log(JSON.stringify({ context, namespace, sourceDigest, taggedReference,
    digest: artifact.digest, podPhase: phase, imageId, output }));
} finally {
  if (createdNamespace) {
    try { kubectl('delete', 'namespace', namespace, '--wait=true', '--timeout=60s'); } catch {}
  }
  try { await Test.run(scratch.destroy(), { providers: provider }); } catch {}
  if (taggedReference) {
    execFileSync('docker', ['image', 'rm', '-f', taggedReference], { stdio: 'ignore', timeout: 30_000 });
  }
  await rm(directory, { recursive: true, force: true });
}
