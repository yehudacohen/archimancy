import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import {
  type DeclaredLocalWebArtifactRoot,
  type DeclaredLocalApplicationWebBuild,
  createLocalCompiledGenerationCache,
  localCompilerSupplierContentIdentity,
  localWebBuildProfileEnvironment,
  localWebBuildRootEnvironment,
  observeCompilationPhase,
  readDeclaredLocalApplicationWebBuild,
  verifyDeclaredLocalWebArtifact,
  withDeclaredLocalWebBuildWorkspace,
} from '@archimancy/compiler';
import { compileLocalDeclaredApplicationWeb, runLocalApplicationWebBuildScript } from '@archimancy/deployment-alchemy/local-application-build';
import { applicationDeploymentCanonicalJsonV1Policy } from '@archimancy/deployment-contract';
import { digestLocalNativeValue } from './local-native-value-digest.js';

const digestApplicationDeploymentValue = (value: unknown): string =>
  digestLocalNativeValue(value, applicationDeploymentCanonicalJsonV1Policy);

const failed = () => new Error('ARCHIMANCY_BUILD_FAILED');
const changed = () => new Error('ARCHIMANCY_BUILD_PREPARATION_CHANGED');
const webCacheRefusals = {
  LOCAL_COMPILE_CACHE_ENTRY_CORRUPT: 'web-build-cache-entry-corrupt',
  LOCAL_COMPILE_CACHE_SOURCE_CHANGED: 'web-build-cache-source-changed',
  LOCAL_COMPILE_CACHE_NONDETERMINISTIC: 'web-build-cache-nondeterministic',
  LOCAL_COMPILE_CACHE_UNAVAILABLE: 'web-build-cache-unavailable',
} as const;

async function localBuildTool() {
  // @environment user PATH
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, 'bun');
    if (!await access(candidate, constants.X_OK).then(() => true).catch(() => false)) continue;
    const path = await realpath(candidate);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o022) !== 0 || info.size < 1 || info.size > 128 * 1024 ** 2) throw failed();
      const hash = createHash('sha256');
      for await (const chunk of file.createReadStream({ start: 0, end: info.size - 1, autoClose: false })) hash.update(chunk);
      const after = await lstat(path);
      if (info.ino !== after.ino || info.dev !== after.dev || info.size !== after.size || info.ctimeMs !== after.ctimeMs) throw changed();
      return { path, digest: hash.digest('hex') };
    } finally { await file.close(); }
  }
  throw failed();
}

/** The issuer owns this finite build before provider admission. A selected
 * publication is private output data until the current compiler captures it. */
export function createLocalNativeDeclaredWebBuild(privateRoot: string, budgetBytes: number, signal: AbortSignal) {
  const stages = new Set<string>();
  let previous: Readonly<{ key: string; artifacts: DeclaredLocalWebArtifactRoot }> | undefined;
  let pending: Promise<void> = Promise.resolve();
  let retirementUnconfirmed = false;
  const removeStage = async (root: string) => {
    await rm(root, { recursive: true, force: true });
    stages.delete(root);
  };

  async function prepare(entrypoint: string, profile: string, configuration: Readonly<Record<string, string | undefined>>) {
    const selected = await readDeclaredLocalApplicationWebBuild(entrypoint, profile);
    if (!selected) return undefined;
    if (signal.aborted) throw failed();
    return withDeclaredLocalWebBuildWorkspace(selected.workspace, signal, () => prepareSelected(entrypoint, profile, configuration, selected));
  }

  async function prepareSelected(entrypoint: string, profile: string, configuration: Readonly<Record<string, string | undefined>>,
    selected: DeclaredLocalApplicationWebBuild) {
    const snapshotConfiguration = () => (selected.declaration.configuration ?? []).map((reference): readonly [string, string | undefined] => {
      const value: unknown = Object.getOwnPropertyDescriptor(configuration, reference)?.value;
      if (value !== undefined && (typeof value !== 'string' || /[\0\r\n]/u.test(value))) throw failed();
      return [reference, value];
    });
    const entries = snapshotConfiguration();
    const environment = Object.fromEntries(entries);
    const tool = await localBuildTool();
    const supplier = await localCompilerSupplierContentIdentity().catch(() => undefined);
    const globalFingerprint = digestApplicationDeploymentValue({
      target: 'local-web', profile, tool: tool.digest, supplier: supplier ?? null,
      configuration: entries.map(([reference, value]) => [reference, value ?? null]),
      platform: process.platform, arch: process.arch, node: process.versions.node,
    });
    const current = {
      globalFingerprint, closed: supplier !== undefined,
      inputs: selected.inputs, targets: [{ id: 'web', fingerprint: globalFingerprint, inputs: selected.inputs.map(value => value.id) }],
    };
    const key = digestApplicationDeploymentValue(current);
    const assertCurrent = async () => {
      if (signal.aborted) throw failed();
      const now = await readDeclaredLocalApplicationWebBuild(entrypoint, profile);
      if (!now || now.workspace !== selected.workspace || digestApplicationDeploymentValue(now.inputs) !== digestApplicationDeploymentValue(selected.inputs)
        || JSON.stringify(snapshotConfiguration()) !== JSON.stringify(entries)) throw changed();
    };
    if (previous?.key === key && supplier) {
      const current = await verifyDeclaredLocalWebArtifact(entrypoint, previous.artifacts).catch(() => undefined);
      await assertCurrent();
      if (current?.identity && current.identity === previous.artifacts.identity) {
        await observeCompilationPhase('web-build-cache-hit', async () => {});
        return current;
      }
    }
    const store = supplier ? createLocalCompiledGenerationCache() : undefined;
    const allocate = async () => {
      const root = await mkdtemp(join(privateRoot, 'web-build-'));
      stages.add(root);
      return { root, workspace: selected.workspace };
    };
    let artifacts = await allocate();
    let repair = false;
    if (store) {
      const restored = await store.restore(key, artifacts.root, budgetBytes, () =>
        assertCurrent().then(async () => await localCompilerSupplierContentIdentity() === supplier && (await localBuildTool()).digest === tool.digest).catch(() => false));
      if (restored.state === 'hit') {
        const current = await verifyDeclaredLocalWebArtifact(entrypoint, artifacts).catch(() => undefined);
        if (current?.identity && restored.result === current.identity) {
          previous = { key, artifacts: current };
          await observeCompilationPhase('web-build-cache-hit', async () => {});
          return current;
        }
        repair = true;
      } else repair = restored.code === 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT';
      const refusal = restored.state === 'hit' ? 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT' : restored.code;
      if (refusal) await observeCompilationPhase(webCacheRefusals[refusal], async () => {});
      if (restored.state === 'hit' || restored.code) {
        await removeStage(artifacts.root);
        artifacts = await allocate();
      }
    }
    await observeCompilationPhase(store ? 'web-build-cache-miss' : 'web-build-cache-disabled', async () => {});
    let published: DeclaredLocalWebArtifactRoot | undefined;
    try {
      await compileLocalDeclaredApplicationWeb({ entrypoint, profile, web: selected.declaration }, {
        async prepare() {
          return {
            current, verifiedOutputs: [], assertCurrent,
            async compile() {
              // @environment user HOME
              await observeCompilationPhase('web-build', () => runLocalApplicationWebBuildScript({
                executable: tool.path, workspace: selected.workspace, script: selected.declaration.script, signal,
                environment: { PATH: [dirname(tool.path), dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
                  HOME: process.env.HOME, ...environment,
                  [localWebBuildRootEnvironment]: artifacts.root, [localWebBuildProfileEnvironment]: profile },
              }));
              return { async commit() {
                published = await verifyDeclaredLocalWebArtifact(entrypoint, artifacts);
                await assertCurrent();
                // Nitro's diagnostic metadata contains creation time and is excluded by the publisher.
                await rm(join(artifacts.root, '.output', 'nitro.json'), { force: true });
                if (store && await localCompilerSupplierContentIdentity() === supplier && (await localBuildTool()).digest === tool.digest) {
                  const refusal = await store.publish(key, artifacts.root, budgetBytes, published.identity, repair);
                  if (refusal) await observeCompilationPhase(webCacheRefusals[refusal], async () => {});
                }
                return { artifactReference: randomUUID(), baselineReference: randomUUID() };
              } };
            },
          };
        },
      }, assertCurrent);
      if (!published) throw failed();
      previous = { key, artifacts: published };
      return published;
    } catch (cause) {
      const code = cause && typeof cause === 'object' ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
      if (code === 'ARCHIMANCY_BUILD_RETIREMENT_UNCONFIRMED') {
        stages.delete(artifacts.root);
        retirementUnconfirmed = true;
      }
      else await removeStage(artifacts.root).catch(() => {});
      throw cause;
    }
  }
  return {
    prepare(entrypoint: string, profile: string, configuration: Readonly<Record<string, string | undefined>>) {
      const built = pending.then(() => prepare(entrypoint, profile, configuration));
      pending = built.then(() => {}, () => {});
      return built;
    },
    async close() {
      await pending;
      await Promise.all([...stages].map(removeStage));
      if (retirementUnconfirmed) throw new Error('ARCHIMANCY_BUILD_RETIREMENT_UNCONFIRMED');
    },
  };
}
