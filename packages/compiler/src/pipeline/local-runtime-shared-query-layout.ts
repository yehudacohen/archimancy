import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { type ApplicationRuntimeArtifact, type ApplicationRuntimeExecutionFiles, parseApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { generatedContainerDockerfile, generatedContainerDockerignore, generatedModuleClosureContainerLayout } from '../application-containers/build-identity.js';
import { assertGeneratedRuntimeExecutionFilesCurrent } from '../application-containers/execution-files.js';
import { generatedRuntimeModuleFilesDigest } from '../application-containers/module-closure.js';
import { recordLaunchFileVerification } from './compilation-observation.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesMember } from './generated-native-private-credential-reader.js';

const hash = (value: string | Uint8Array) => 'sha256:' + createHash('sha256').update(value).digest('hex');
const fileModuleSource = generatedNativeQueryPrivateProviderFiles();
const fileModuleDigest = hash(fileModuleSource);
const fileModuleBytes = Buffer.byteLength(fileModuleSource);

function hasPrivateProviderFileModule(artifact: ApplicationRuntimeArtifact): boolean {
  const files = artifact.container?.executionFiles;
  return files?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1'
    && files.files.some(file => file.kind === 'module' && file.path === nativeQueryPrivateProviderFilesMember
      && file.digest === fileModuleDigest && file.bytes === fileModuleBytes);
}

async function verifyLaunchFiles(contextPath: string, files: ApplicationRuntimeExecutionFiles): Promise<void> {
  const started = performance.now();
  let failed = true;
  try {
    await assertGeneratedRuntimeExecutionFilesCurrent(contextPath, contextPath, files);
    failed = false;
  } finally {
    recordLaunchFileVerification(files.apiVersion, started, failed);
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** @internal Shared strict v2alpha1 execution-files/layout validation without location screening. */
export async function verifySharedQueryExecutionLayout(artifact: ApplicationRuntimeArtifact,
  retainedPrivateProviderFiles: boolean): Promise<ApplicationRuntimeExecutionFiles | undefined> {
  const container = artifact.container, files = parseApplicationRuntimeExecutionFiles(container?.executionFiles);
  if (artifact.privateConfigurationDelivery || !container || !files || files.apiVersion !== 'archimancy.runtimeExecutionFiles/v2alpha1') return undefined;
  if (retainedPrivateProviderFiles && !hasPrivateProviderFileModule(artifact)) return undefined;
  const entry = files.files.find(file => file.kind === 'entrypoint'), control = files.files.find(file => file.kind === 'dockerfile');
  const ignore = files.files.find(file => file.kind === 'dockerignore');
  if (!entry || !control || !ignore || files.files.some(file => !['entrypoint', 'module', 'dockerfile', 'dockerignore'].includes(file.kind))
    || artifact.source !== join(container.contextPath, entry.path) || artifact.digest !== entry.digest
    || control.path !== dirname(entry.path) + '/Dockerfile' || ignore.path !== control.path + '.dockerignore'
    || container.dockerfilePath !== join(container.contextPath, control.path) || container.entrypoint !== generatedModuleClosureContainerLayout(entry.path).entrypoint
    || container.command.length !== 2 || container.command[0] !== 'node' || container.command[1] !== container.entrypoint) return undefined;
  await verifyLaunchFiles(container.contextPath, files);
  return files;
}

/** @internal Strict Dockerfile, dockerignore and sourceDigest validation for a shared v2alpha1 query artifact. */
export async function verifySharedQueryContainerDigest(artifact: ApplicationRuntimeArtifact,
  files: ApplicationRuntimeExecutionFiles): Promise<{ readonly source: string; readonly buildDigest: string }> {
  const container = artifact.container;
  const entry = files.files.find(file => file.kind === 'entrypoint'), control = files.files.find(file => file.kind === 'dockerfile');
  const ignore = files.files.find(file => file.kind === 'dockerignore');
  if (!container || !entry || !control || !ignore) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
  const moduleFiles = files.files.filter(file => file.kind === 'module').map(file => file.path);
  const expectedDockerfile = generatedContainerDockerfile({ baseImage: container.baseImage, sourceFile: entry.path,
    destinationFile: generatedModuleClosureContainerLayout(entry.path).destinationFile, destinationDirectory: '/app', command: container.command, moduleFiles });
  const expectedIgnore = generatedContainerDockerignore({ sourceFile: entry.path, moduleFiles, dockerfile: control.path });
  if (control.digest !== hash(expectedDockerfile) || control.bytes !== Buffer.byteLength(expectedDockerfile)
    || ignore.digest !== hash(expectedIgnore) || ignore.bytes !== Buffer.byteLength(expectedIgnore)) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
  const source = generatedRuntimeModuleFilesDigest(files.files);
  const buildDigest = 'sha256:' + createHash('sha256').update(source).update('\0').update(expectedDockerfile)
    .update('\0').update('').update('\0').update('').digest('hex');
  if (buildDigest !== container.sourceDigest) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
  await verifyLaunchFiles(container.contextPath, files);
  return { source, buildDigest };
}

/** @internal Strict v2alpha1 execution-files/layout verification for a retained
 * root-edit query artifact whose cold baseline was already non-location-independent.
 * Verifies every emitted file, Dockerfile, dockerignore and sourceDigest, and returns
 * a currentness reproof callback without minting any relocation LaunchIdentity. */
export async function verifyRetainedRootQueryExecutionFiles(input: ApplicationRuntimeArtifact,
  retainedPrivateProviderFiles = false): Promise<(() => Promise<void>) | undefined> {
  const artifact = deepFreeze(structuredClone(input));
  if (artifact.role !== 'reactive') return undefined;
  const files = await verifySharedQueryExecutionLayout(artifact, retainedPrivateProviderFiles);
  if (!files || !artifact.container) return undefined;
  await verifySharedQueryContainerDigest(artifact, files);
  const contextPath = artifact.container.contextPath;
  return () => assertGeneratedRuntimeExecutionFilesCurrent(contextPath, contextPath, files);
}
