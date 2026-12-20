import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { generatedRuntimeModuleFilesDigest } from '../application-containers/module-closure.js';
import { type ApplicationRuntimeArtifact, parseApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { generatedContainerBuildIdentity, generatedContainerDockerfile, generatedContainerDockerignore, generatedModuleClosureContainerLayout } from '../application-containers/build-identity.js';
import { assertGeneratedRuntimeExecutionFilesCurrent, captureGeneratedRuntimeExecutionFiles } from '../application-containers/execution-files.js';
import type { LocalDevQueryProcessCandidate } from './local-dev-query-process-owner.js';

type Publication = LocalDevQueryProcessCandidate['publication']['placements'][number];
type Check = 'layout' | 'contract' | 'entrypoint' | 'container' | 'publication' | 'bytes';
const errors = new WeakSet<Error>();
function fail(check: Check): never {
  const cause = new Error(`LOCAL_DEV_QUERY_METADATA_CHECKPOINT_REQUIRED check=${check}`); errors.add(cause); throw cause;
}
const hash = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

/** @internal Read-only DATA projection, never native lowering or reuse authority.
 * The enclosing byte-set owner must reprove BOTH actual origins/pins before and
 * after this call. Only the maintained uncompressed queryGateway Node layout,
 * with a present v1 three-file contract and no image-included map/payload/SQL, is
 * supported. Unknown layouts refuse; no chmod, file write or relocation occurs.
 * External resolver, source/private inputs, environment slots and claim/Ready
 * authority remain independent gates even when this metadata is well formed. */
export async function deriveLocalDevQueryArtifactMetadata(graphName: string, baseline: ApplicationRuntimeArtifact,
  publication: Publication): Promise<ApplicationRuntimeArtifact> {
  try {
    const container = baseline.container;
    if (container?.executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1')
      return await deriveSharedMetadata(graphName, baseline, publication);
    if (baseline.role !== 'reactive' || !container || container.entrypoint !== '/app/runtime.mjs'
      || container.command.length !== 2 || container.command[0] !== 'node' || container.command[1] !== container.entrypoint
      || !/@sha256:[a-f0-9]{64}$/u.test(container.baseImage)
      || baseline.source !== join(container.contextPath, 'runtime.mjs') || container.dockerfilePath !== join(container.contextPath, 'Dockerfile')) fail('layout');
    const previous = parseApplicationRuntimeExecutionFiles(container.executionFiles);
    if (previous?.apiVersion !== 'archimancy.runtimeExecutionFiles/v1alpha1' || previous.files.length !== 3 || !previous.files.some(file => file.kind === 'entrypoint' && file.path === 'runtime.mjs')
      || previous.files.some(file => !['entrypoint', 'dockerfile', 'dockerignore'].includes(file.kind))) fail('contract');
    const entry = previous.files.find(file => file.kind === 'entrypoint');
    if (!entry || entry.digest !== baseline.digest) fail('entrypoint');
    const dockerfile = generatedContainerDockerfile({ baseImage: container.baseImage, sourceFile: 'runtime.mjs', destinationFile: 'runtime.mjs',
      destinationDirectory: '/app', command: container.command });
    const ignore = generatedContainerDockerignore({ sourceFile: 'runtime.mjs' });
    const layoutMatches = (files: NonNullable<typeof previous>['files']) =>
      files.some(file => file.kind === 'dockerfile' && file.digest === hash(dockerfile) && file.bytes === Buffer.byteLength(dockerfile))
      && files.some(file => file.kind === 'dockerignore' && file.digest === hash(ignore) && file.bytes === Buffer.byteLength(ignore));
    if (!layoutMatches(previous.files)) fail('container');
    const before = generatedContainerBuildIdentity({ graphName, role: 'queryGateway', workloadName: baseline.name,
      sourceDigest: baseline.digest, dockerfile });
    if (before.imageName !== container.imageName || before.image !== container.image || before.tag !== container.tag
      || before.sourceDigest !== container.sourceDigest) fail('container');
    // The original contract must still describe actual owned bytes. This check
    // is independent of the outer complete-generation / published-context pins.
    await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, container.contextPath, previous);
    const { placement, files } = publication;
    if (publication.nodeId !== baseline.nodeId || placement.entrypoint !== join(placement.directory, 'runtime.mjs')) fail('publication');
    const selected = await captureGeneratedRuntimeExecutionFiles(placement.directory, previous.files.map(({ path, kind }) => ({ path, kind })));
    if (!layoutMatches(selected.files)) fail('container');
    for (const file of selected.files) {
      const published = files.files.find(row => row.path === file.path);
      if (!published || published.bytes !== file.bytes || published.mode !== file.mode || published.digest !== file.digest) fail('publication');
    }
    const next = selected.files.find(file => file.kind === 'entrypoint'); if (!next) fail('entrypoint');
    const identity = generatedContainerBuildIdentity({ graphName, role: 'queryGateway', workloadName: baseline.name,
      sourceDigest: next.digest, dockerfile });
    return Object.freeze({ ...baseline, source: placement.entrypoint, digest: next.digest,
      container: Object.freeze({ ...container, ...identity, contextPath: placement.directory,
        dockerfilePath: join(placement.directory, 'Dockerfile'), executionFiles: selected }) });
  } catch (cause) {
    if (cause instanceof Error && errors.has(cause)) throw cause;
    // Filesystem/provider messages and paths never leave this private corridor.
    return fail('bytes');
  }
}

/** Same original publication/currentness corridor for a complete generated ESM
 * graph. A table is DATA: both origins/pins and fresh native lowering remain
 * mandatory, and every changed module contributes to the restart identity. */
async function deriveSharedMetadata(graphName: string, baseline: ApplicationRuntimeArtifact,
  publication: Publication): Promise<ApplicationRuntimeArtifact> {
  const container = baseline.container, previous = parseApplicationRuntimeExecutionFiles(container?.executionFiles);
  if (!container || baseline.role !== 'reactive' || !previous || previous.apiVersion !== 'archimancy.runtimeExecutionFiles/v2alpha1'
    || !/@sha256:[a-f0-9]{64}$/u.test(container.baseImage)) return fail('layout');
  const beforeEntry = previous.files.find(file => file.kind === 'entrypoint');
  const control = previous.files.find(file => file.kind === 'dockerfile');
  if (!beforeEntry || !control || baseline.source !== join(container.contextPath, beforeEntry.path)
    || beforeEntry.digest !== baseline.digest || container.dockerfilePath !== join(container.contextPath, control.path)
    || control.path !== dirname(beforeEntry.path) + '/Dockerfile'
    || container.entrypoint !== generatedModuleClosureContainerLayout(beforeEntry.path).entrypoint || container.command.length !== 2
    || container.command[0] !== 'node' || container.command[1] !== container.entrypoint) return fail('layout');
  const layout = (files: NonNullable<typeof previous>) => {
    const entry = files.files.find(file => file.kind === 'entrypoint');
    if (!entry || entry.path !== beforeEntry.path || files.files.some(file => !['entrypoint', 'module', 'dockerfile', 'dockerignore'].includes(file.kind))) return fail('contract');
    const modules = files.files.filter(file => file.kind === 'module').map(file => file.path);
    const dockerfile = generatedContainerDockerfile({ baseImage: container.baseImage, sourceFile: entry.path,
      destinationFile: generatedModuleClosureContainerLayout(entry.path).destinationFile, destinationDirectory: '/app', command: container.command, moduleFiles: modules });
    const ignore = generatedContainerDockerignore({ sourceFile: entry.path, moduleFiles: modules, dockerfile: control.path });
    if (!files.files.some(file => file.kind === 'dockerfile' && file.path === control.path
      && file.digest === hash(dockerfile) && file.bytes === Buffer.byteLength(dockerfile))
      || !files.files.some(file => file.kind === 'dockerignore' && file.path === control.path + '.dockerignore'
        && file.digest === hash(ignore) && file.bytes === Buffer.byteLength(ignore))) return fail('container');
    return generatedContainerBuildIdentity({ graphName, role: 'queryGateway', workloadName: baseline.name,
      sourceDigest: generatedRuntimeModuleFilesDigest(files.files), dockerfile });
  };
  const before = layout(previous);
  if (before.imageName !== container.imageName || before.image !== container.image || before.tag !== container.tag
    || before.sourceDigest !== container.sourceDigest) return fail('container');
  await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, container.contextPath, previous);
  const selected = parseApplicationRuntimeExecutionFiles(publication.executionFiles);
  if (!selected || selected.apiVersion !== previous.apiVersion || publication.nodeId !== baseline.nodeId
    || publication.placement.entrypoint !== join(publication.placement.directory, beforeEntry.path)
    || publication.files.files.length !== selected.files.length) return fail('publication');
  const identity = layout(selected);
  await assertGeneratedRuntimeExecutionFilesCurrent(publication.placement.directory, publication.placement.directory, selected);
  for (const file of selected.files) {
    const actual = publication.files.files.find(row => row.path === file.path);
    if (!actual || actual.digest !== file.digest || actual.bytes !== file.bytes || actual.mode !== file.mode) return fail('publication');
  }
  const next = selected.files.find(file => file.kind === 'entrypoint'); if (!next) return fail('entrypoint');
  return Object.freeze({ ...baseline, source: publication.placement.entrypoint, digest: next.digest,
    container: Object.freeze({ ...container, ...identity, contextPath: publication.placement.directory,
      dockerfilePath: join(publication.placement.directory, control.path), executionFiles: selected }) });
}
