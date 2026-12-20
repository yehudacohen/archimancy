import './node-register-typescript.mjs';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (typeof process.versions.bun === 'string') {
  if (process.env.ARCHIMANCY_NODE_BUILD_HANDOFF_ATTEMPT === '1') {
    console.error('Archimancy build requires Node, but the node handoff resolved to Bun. Configure PATH so node names a Node runtime.');
    process.exit(1);
  } else {
    process.exit(await runNodeHandoff([
    fileURLToPath(import.meta.url),
    process.argv[2] ?? '{}',
    ]));
  }
}

if (process.exitCode === undefined && process.release?.name !== 'node') {
  throw new Error('Archimancy build runner requires a Node runtime.');
}

const request = JSON.parse(process.argv[2] ?? '{}');
const cwd = resolve(request.cwd ?? process.cwd());
const options = request.options ?? {};
const workspaceRoot = await findWorkspaceRoot(cwd);
process.chdir(cwd);

if (workspaceRoot) {
  process.env.ARCHIMANCY_WORKSPACE_ROOT = workspaceRoot;
}

// The source child registers its TypeScript resolver above; package consumers
// load the emitted JavaScript sibling through the same relative import.
// static-import-exception: workspace .js-to-.ts sibling resolution must occur after the loader registers; published consumers use the emitted JS sibling.
const { applicationBuildSourceMapPolicy } = await import('./application-build-source-map-policy.js');
// static-import-exception: same workspace .js-to-.ts sibling resolution as above.
const { applicationBuildTypeKroLogLevel } = await import('./application-build-log-policy.js');
// TypeKro reads its level when it is first imported, so set it before the compiler loads.
const typeKroLogLevel = applicationBuildTypeKroLogLevel(options, process.env);
if (typeKroLogLevel !== undefined) process.env.TYPEKRO_LOG_LEVEL = typeKroLogLevel;

const compilerUrl = workspaceRoot
  ? pathToFileURL(join(workspaceRoot, 'packages/compiler/src/index.ts')).href
  : import.meta.resolve('@archimancy/compiler');
// static-import-exception: the isolated build host selects workspace TypeScript or published JavaScript without bundling a second compiler copy.
const { compileTypeKroComposition, createCompilerPipeline, withCompilerOutputRun } = await import(compilerUrl);
const installationSpec = options.installationSpecPath
  ? await readInstallationSpec(
      resolve(cwd, options.installationSpecPath),
    )
  : undefined;
const connectionBindings = options.connectionBindings
  ? JSON.parse(await readFile(resolve(cwd, options.connectionBindings), 'utf8'))
  : undefined;
const typeKro = Boolean(options.typekro);
const retention = options.outputRetention ?? 'retained';
if (retention !== 'ephemeral' && retention !== 'retained') throw new Error(`Unsupported output retention mode ${retention}; use ephemeral or retained.`);

const compileRequest = {
  entrypoint: request.entrypoint,
  ...(options.outDir ? { outDir: options.outDir } : {}),
  ...(options.operatorName ? { operatorName: options.operatorName } : {}),
  ...(options.compositionName ? { compositionName: options.compositionName } : {}),
  ...(typeKro ? { operationCatalogPolicy: options.production ? 'production' : 'development' } : {}),
  ...(options.executionTarget
    ? { executionTarget: options.executionTarget }
    : options.localDevelopment
      ? { executionTarget: 'local' }
      : {}),
  ...(options.profile
    ? { profile: options.profile, configuration: process.env }
    : {}),
  ...(typeKro && options.localDevelopment ? { omitDeclaredLocalWebArtifacts: true } : {}),
  ...(installationSpec ? { installationSpec } : {}),
  runtimeVersionRange: '^0.1.0',
  handlerAbiVersion: 'archimancy.handler/v1alpha1',
  adapter: 'wasmComponent',
  ...(connectionBindings
    ? typeKro
      ? { operatorKubernetesConnectionBindings: connectionBindings }
      : { kubernetesConnectionBindings: connectionBindings }
    : {}),
  portability: {
    deterministicBuild: true,
    allowEnvironmentAccess: false,
    allowFilesystemAccess: false,
    allowNetworkAccess: true,
    allowedHostImports: [],
    sourceMaps: applicationBuildSourceMapPolicy(typeKro ? options.profile : undefined),
  },
  artifactStorage: {
    retention,
    ...(options.retainedOutputBudgetBytes !== undefined ? { retainedOutputBudgetBytes: options.retainedOutputBudgetBytes } : {}),
  },
};

async function compile(request) {
  return typeKro
    ? compileTypeKroComposition(request)
    : createCompilerPipeline().run(request);
}

const result = retention === 'ephemeral'
  ? await withCompilerOutputRun({ root: resolve(cwd, '.archimancy/runs'), retention: 'ephemeral' }, (run) => compile({
      ...compileRequest,
      outDir: run.path,
      artifactStorage: { ...compileRequest.artifactStorage, retention: run.retention },
    }))
  : await compile(compileRequest);

if (!result.ok) {
  // One line that starts with the diagnostic code, so the caller can name the failure without parsing prose.
  const { code, message } = result.error;
  console.error(message.startsWith(`${code}:`) ? message : `${code}: ${message}`);
  process.exitCode = 1;
} else if (typeKro) {
  console.log(`Built TypeKro composition ${result.value.artifacts.manifest.metadata.name}`);
  console.log(`Operators: ${result.value.artifacts.operatorArtifacts.length}`);
  if (retention === 'ephemeral') {
    console.log('Ephemeral qualification output cleaned; no artifact paths are retained.');
  } else {
    console.log(`Composition: ${result.value.artifacts.manifestJsonPath}`);
    console.log(`Resources: ${result.value.artifacts.combinedYamlPath}`);
    console.log(`Apply: ${result.value.artifacts.applyScriptPath}`);
  }
} else {
  console.log(`Built ${result.value.manifest.metadata.name}`);
  if (retention === 'ephemeral') {
    console.log('Ephemeral qualification output cleaned; no artifact paths are retained.');
  } else {
    console.log(`Manifest: ${result.value.artifacts.manifestJsonPath}`);
    console.log(`Kubernetes: ${result.value.artifacts.generatedDeploymentYamlPath
      ? result.value.artifacts.generatedDeploymentYamlPath.replace(/deployment-[^/]+\.yaml$/, '')
      : '<not emitted>'}`);
    console.log(`Apply: ${result.value.artifacts.generatedApplyScriptPath ?? '<not emitted>'}`);
  }
}

async function findWorkspaceRoot(start) {
  let current = resolve(start);
  for (;;) {
    if (
      await fileExists(join(current, 'packages/compiler/src/index.ts'))
      && await fileExists(join(current, 'packages/archimancy/src/index.ts'))
    ) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readInstallationSpec(path) {
  const sourceUrl = new URL('./application-deployment-instance-files.ts', import.meta.url);
  const moduleUrl = await fileExists(fileURLToPath(sourceUrl))
    ? sourceUrl
    : new URL('./application-deployment-instance-files.js', import.meta.url);
  // static-import-exception: The source runner and published runner have
  // different extensions; select the one that exists without two code paths.
  const { readExplicitApplicationInstallationSpec } = await import(moduleUrl.href); // static-import-exception: source/published extension selection
  return readExplicitApplicationInstallationSpec(path);
}

function runNodeHandoff(args) {
  return run('node', args, {
    ...process.env,
    ARCHIMANCY_NODE_BUILD_HANDOFF_ATTEMPT: '1',
  });
}

function run(command, args, env = process.env) {
  return new Promise((resolveCode) => {
    const child = spawn(command, args, { stdio: 'inherit', env });
    child.on('close', (code) => resolveCode(code ?? 1));
    child.on('error', () => resolveCode(1));
  });
}
