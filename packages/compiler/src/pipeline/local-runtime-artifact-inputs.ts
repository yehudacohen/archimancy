import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { recoverRetainedDebugMember } from '../artifacts/retained-debug-capsule.js';
import { resolveLocalOutputMetafileMember } from '../artifacts/local-output-paths.js';
import { isProtectedApplicationBuildInputPath } from '../bundling/application-build-input-observation.js';
import { applicationSourceWorkspaceRoot } from './entrypoint-handler-instrumentation.js';
import { observeLocalDevModuleDigest } from './local-dev-body-module-currentness.js';

type InputWitness = Awaited<ReturnType<typeof observeLocalDevModuleDigest>>;
const maximumMetafileBytes = 32 * 1024 * 1024;
export interface LocalRuntimeArtifactInputs {
  readonly artifacts: ReadonlyMap<string, readonly string[]>;
  readonly files: ReadonlyMap<string, InputWitness>;
}

function inside(root: string, path: string) {
  const name = relative(root, path);
  return name !== '' && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read the emitted artifact's own retained esbuild metafile. Restrict editable
 * inputs to files in the source workspace; generated files and installed
 * suppliers keep their existing generation and compiler-unit proofs. */
export async function captureLocalRuntimeArtifactInputs(artifacts: readonly ApplicationRuntimeArtifact[],
  generation: string, entrypoint: string): Promise<LocalRuntimeArtifactInputs | undefined> {
  const root = join(generation, 'typekro');
  const targets = new Map<string, readonly string[]>();
  const files = new Map<string, InputWitness>();
  const coordinate = (name: string) => resolveLocalOutputMetafileMember(root, name)
    ?? (name.startsWith('<') || /^[a-z][a-z0-9+.-]*:/iu.test(name) ? undefined : resolve(name));
  try {
    const workspace = applicationSourceWorkspaceRoot(entrypoint);
    for (const artifact of artifacts) {
      if (!inside(root, artifact.source) || !artifact.source.endsWith('.mjs')) return;
      // The captured host is covered by localApplicationRuntimeSourceSnapshot.
      const standaloneHost = artifact.role === 'http' && !artifact.container;
      if (standaloneHost && artifact.privateConfigurationDelivery === 'environment') continue;
      const name = `${basename(artifact.source, '.mjs')}.esbuild-meta.json`;
      const metafile = join(dirname(artifact.source), name);
      if (standaloneHost) {
        const metadata = await lstat(metafile);
        if (!metadata.isFile() || metadata.size > maximumMetafileBytes || await realpath(metafile) !== metafile) return;
      }
      const bytes = standaloneHost ? await readFile(metafile) : await recoverRetainedDebugMember(root, relative(root, metafile));
      if (bytes.byteLength > maximumMetafileBytes) return;
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      if (!record(value) || !record(value.inputs) || !record(value.outputs)) return;
      const outputs = Object.keys(value.outputs).map(coordinate);
      if (!outputs.includes(artifact.source) && !(artifact.role === 'reactive'
        && outputs.includes(join(dirname(artifact.source), 'members.mjs')))) return;
      const consumed = new Set<string>();
      for (const name of Object.keys(value.inputs)) {
        const path = coordinate(name);
        if (!path || !inside(workspace, path) || inside(generation, path)
          || relative(workspace, path).split(sep).includes('node_modules')) continue;
        if (isProtectedApplicationBuildInputPath(path) || files.size >= 16_384) return;
        consumed.add(path);
        if (!files.has(path)) {
          const file = await observeLocalDevModuleDigest(path);
          if (file.identity.realPath !== path) return;
          files.set(path, file);
        }
      }
      targets.set(applicationRuntimeArtifactId(artifact), Object.freeze([...consumed].sort()));
    }
    return { artifacts: targets, files };
  } catch {
    // Missing or unrepresentable metadata leaves the normal checked path.
    return undefined;
  }
}

/** Join one observation per distinct file even when several workers bundle
 * it. A missing or unobservable path requires the checked discovery path. */
export async function changedLocalRuntimeArtifactInputs(baseline: LocalRuntimeArtifactInputs) {
  const changed = new Set<string>();
  const current = new Map<string, InputWitness>();
  try {
    for (const [path, before] of baseline.files) {
      const after = await observeLocalDevModuleDigest(path, before.identity);
      if (after.identity.realPath !== path) return;
      if (after.digest !== before.digest) changed.add(path);
      current.set(path, after);
    }
    const targets = new Set([...baseline.artifacts].filter(([, files]) => files.some(path => changed.has(path))).map(([id]) => id));
    return { targets, current };
  } catch {
    return undefined;
  }
}
