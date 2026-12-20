import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { applicationGraphWithInferredApplicationHost, emitGeneratedApplicationHost } from '../src/application-host/index.js';
import { nativeRuntimeInstallation, nativeRuntimeImports, nativeRuntimeInstallSelector } from '../src/bundling/native-runtime-installation.js';
import { inspectInstalledRuntimePackages } from '../src/bundling/native-runtime-package.js';
import { build } from '../src/bundling/observed-esbuild.js';
import { nativeRuntimePackagePlugin } from '../src/pipeline/runtime-entrypoint.js';

const run = promisify(execFile);
const image = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';
const loaderName = '@neutral/published-platform-loader';
const platformName = '@neutral/target-platform-data';

async function fixture(root: string, archive: boolean) {
  const vendor = join(root, 'node_modules', loaderName);
  const program = "const fs = require('node:fs'); const path = require('node:path');\n"
    + "exports.value = fs.readFileSync(path.join(__dirname, process.platform + '-' + process.arch + '.fixture'), 'utf8');\n";
  const declaration = { name: loaderName, version: '1.0.0', main: 'index.cjs',
    ...(archive ? { binary: { module_name: 'neutral', module_path: 'prebuilds' } }
      : { optionalDependencies: { [platformName]: '1.0.0' } }),
  };
  const target = archive ? join(root, 'package') : vendor;
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'package.json'), JSON.stringify(declaration));
  await writeFile(join(target, 'index.cjs'), program);
  await writeFile(join(target, 'linux-arm64.fixture'), 'platform-file-loaded');
  const sha512 = (value: Buffer | string) => 'sha512-' + createHash('sha512').update(value).digest('base64');
  let loader: readonly unknown[];
  if (archive) {
    const tarball = join(root, 'loader.tgz');
    await run('tar', ['-czf', tarball, '-C', root, 'package']);
    await mkdir(vendor, { recursive: true });
    await writeFile(join(vendor, 'package.json'), JSON.stringify(declaration));
    await writeFile(join(vendor, 'index.cjs'), program);
    loader = [loaderName + '@./loader.tgz', {}, sha512(await readFile(tarball))];
  } else {
    loader = [loaderName + '@1.0.0', '', { optionalDependencies: { [platformName]: '1.0.0' } }, sha512('loader')];
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'neutral-native-image', dependencies: { [loaderName]: archive ? 'file:./loader.tgz' : '1.0.0' },
    trustedDependencies: [],
  }));
  await writeFile(join(root, 'bun.lock'), JSON.stringify({
    lockfileVersion: 1, packages: {
      [loaderName]: loader,
      ...(!archive ? { [platformName]: [platformName + '@1.0.0', '', { os: 'linux', cpu: 'arm64' }, sha512('target')] } : {}),
    },
  }));
  const entrypoint = join(root, 'application.mjs');
  await writeFile(entrypoint, `import { value } from ${JSON.stringify(loaderName)}; console.log(process.platform + '-' + process.arch + ':' + value);`);
  const artifactDir = join(root, 'image');
  const sourcePath = join(artifactDir, 'main.mjs');
  const result = await build({ entryPoints: [entrypoint], outfile: sourcePath, bundle: true, metafile: true,
    format: 'esm', platform: 'node', plugins: [nativeRuntimePackagePlugin('kubernetes', entrypoint, true)] });
  const source = await readFile(sourcePath);
  const artifact = await emitGeneratedApplicationContainer({
    graphName: 'neutral-native-image', role: 'test', workloadName: 'platform-loader', artifactDir, sourcePath,
    entrypoint: '/app/main.mjs', baseImage: image, sourceDigest: 'sha256:' + createHash('sha256').update(source).digest('hex'),
    nativePackages: nativeRuntimeImports(result.metafile),
  });
  return { entrypoint, source, result, artifact };
}

async function capturedHostArtifact(root: string, entrypoint: string) {
  const manifestRoot = join(root, '.archimancy/web-artifacts');
  const outputRoot = join(root, 'dist/web');
  await mkdir(manifestRoot, { recursive: true });
  await mkdir(join(outputRoot, 'server'), { recursive: true });
  await mkdir(join(outputRoot, 'assets'), { recursive: true });
  const files = new Map([
    ['server/index.mjs', Buffer.from("import '../assets/native-shared.mjs';\n")],
    ['assets/native-shared.mjs', await readFile(entrypoint)],
    ['assets/client.mjs', Buffer.from(`require(${JSON.stringify(loaderName)});\n`)],
  ]);
  const artifacts = await Promise.all([...files].map(async ([path, content]) => {
    await writeFile(join(outputRoot, path), content);
    return { path, bytes: content.length, digest: createHash('sha256').update(content).digest('hex') };
  }));
  await writeFile(join(manifestRoot, 'server.json'), JSON.stringify({
    apiVersion: 'archimancy.webArtifact/v1alpha1', kind: 'ApplicationWebArtifact',
    application: relative(root, entrypoint), output: 'dist/web', target: 'server',
    queryValidationProtocol: jsonSchemaCallableValidationProtocol,
    digest: 'sha256:' + createHash('sha256').update(JSON.stringify(artifacts)).digest('hex'),
    entrypoint: 'server/index.mjs', artifacts,
  }));
  const graph = await applicationGraphWithInferredApplicationHost({
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
    metadata: { name: 'neutral-native-image', namespace: 'neutral-native-image' },
    nodes: [], edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  }, entrypoint);
  const contextPath = join(root, 'host');
  await emitGeneratedApplicationHost({ graph, entrypoint, outDir: contextPath });
  return { contextPath, dockerfilePath: join(contextPath, 'Dockerfile.archimancy-host') };
}

describe('native packages in generated Node images', () => {
  it('projects an exact locked platform package that is absent from the compiler host', async () => {
    const root = await mkdtemp(join(await workspaceScratchRoot(), 'native-runtime-lock-'));
    try {
      const { artifact, entrypoint, result, source } = await fixture(root, false);
      const plan = nativeRuntimeInstallation(nativeRuntimeImports(result.metafile));
      expect(plan?.lockfile).toContain(platformName + '@1.0.0');
      expect(plan?.lockfile).toContain('"cpu": "arm64"');
      expect(plan?.manifest).toContain('"trustedDependencies":[]');
      expect(source.toString()).toMatch(/from "@archimancy-native\/pkg-[a-f0-9]{32}"/u);
      expect(source.toString()).not.toContain(root);
      const dockerfile = await readFile(artifact.dockerfilePath, 'utf8');
      expect(dockerfile).toContain(plan?.lockfile ?? 'missing lock');
      expect(dockerfile).toContain('bun --no-env-file install --frozen-lockfile');
      const host = await capturedHostArtifact(root, entrypoint);
      expect(await readFile(host.dockerfilePath, 'utf8')).toContain(plan?.lockfile ?? 'missing lock');
      expect(await readFile(join(host.contextPath, 'context/assets/native-shared.mjs'), 'utf8')).toContain('@archimancy-native/pkg-');
      expect(await readFile(join(host.contextPath, 'context/assets/client.mjs'), 'utf8')).toContain(loaderName);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps distinct versions selected by nested dependency edges', async () => {
    const root = await mkdtemp(join(await workspaceScratchRoot(), 'native-runtime-nested-lock-'));
    try {
      const modules = join(root, 'node_modules');
      const common = '@neutral/shared-loader-input';
      const registryRow = (name: string, version: string, dependencies = {}) => [
        name + '@' + version, '', { dependencies }, 'sha512-' + createHash('sha512').update(name + version).digest('base64'),
      ];
      await writeFile(join(root, 'bun.lock'), JSON.stringify({ lockfileVersion: 1, packages: {
        '@neutral/left': registryRow('@neutral/left', '1.0.0', { [common]: '1.0.0' }),
        '@neutral/right': registryRow('@neutral/right', '1.0.0', { [common]: '2.0.0' }),
        [common]: registryRow(common, '1.0.0'),
        ['@neutral/right/' + common]: registryRow(common, '2.0.0'),
      } }));
      async function install(directory: string, name: string, version: string, dependencies = {}) {
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version, dependencies }));
      }
      const left = join(modules, '@neutral/left');
      const right = join(modules, '@neutral/right');
      await install(left, '@neutral/left', '1.0.0', { [common]: '1.0.0' });
      await install(right, '@neutral/right', '1.0.0', { [common]: '2.0.0' });
      await install(join(modules, common), common, '1.0.0');
      await install(join(right, 'node_modules', common), common, '2.0.0');
      const packages = inspectInstalledRuntimePackages();
      const selector = nativeRuntimeInstallSelector(join(root, 'application.ts'));
      const selected = [left, right].map(directory => {
        const pkg = packages.containing(join(directory, 'index.cjs'));
        const selected = pkg && selector.select(pkg);
        if (!selected) throw new Error('Missing installed native lock root');
        return selected;
      });
      const recipe = nativeRuntimeInstallation(selected);
      expect(recipe?.lockfile).toContain(common + '@1.0.0');
      expect(recipe?.lockfile).toContain(common + '@2.0.0');
      expect(recipe?.lockfile).toMatch(/"@archimancy-native\/pkg-[a-f0-9]{32}\/@neutral\/shared-loader-input":/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.runIf(process.env.ARCHIMANCY_NATIVE_IMAGE_TEST === '1')('runs generated workload and captured host images with their target-installed loader on linux/arm64', async () => {
    const root = await mkdtemp(join(await workspaceScratchRoot(), 'native-runtime-linux-'));
    try {
      const { artifact, entrypoint } = await fixture(root, true);
      const host = await capturedHostArtifact(root, entrypoint);
      for (const imageArtifact of [artifact, host]) {
        const iidfile = join(imageArtifact.contextPath, 'image-id');
        await run('docker', ['buildx', 'build', '--platform', 'linux/arm64', '--load', '--iidfile', iidfile,
          '-f', imageArtifact.dockerfilePath, imageArtifact.contextPath], { timeout: 600_000, maxBuffer: 2_000_000 });
        const id = (await readFile(iidfile, 'utf8')).trim();
        const { stdout } = await run('docker', ['run', '--rm', '--platform', 'linux/arm64', id], { timeout: 60_000 });
        expect(stdout.trim()).toBe('linux-arm64:platform-file-loaded');
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 720_000);
});
