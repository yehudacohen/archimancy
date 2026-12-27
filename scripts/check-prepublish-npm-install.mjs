import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { publicPackageNames } from './publishable-packages.mjs';

const execFileAsync = promisify(execFile);

const DEPENDENCY_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

export const defaultScenarios = Object.freeze([
  Object.freeze({
    name: 'archimancy-and-cli',
    entryPackages: Object.freeze(['@archimancy/archimancy', '@archimancy/cli']),
    importSpecifiers: Object.freeze([
      '@archimancy/archimancy',
      '@archimancy/deployment-alchemy',
      'alchemy/Stack',
      './node_modules/alchemy/lib/Stack.js',
    ]),
    runCliHelp: true,
  }),
  Object.freeze({
    name: 'deployment-alchemy-standalone',
    entryPackages: Object.freeze(['@archimancy/deployment-alchemy']),
    importSpecifiers: Object.freeze([
      '@archimancy/deployment-alchemy',
      'alchemy/Stack',
      './node_modules/alchemy/lib/Stack.js',
    ]),
    runCliHelp: false,
  }),
]);

/**
 * Collect the transitive closure of internal candidate packages reachable from
 * `entryPackages` via `dependencies`, `optionalDependencies`, and non-optional
 * `peerDependencies`.
 */
export function collectCandidateClosure(packageByName, entryPackages) {
  const included = new Set();
  const pending = [...entryPackages];
  while (pending.length > 0) {
    const packageName = pending.shift();
    if (!packageName || included.has(packageName)) continue;
    const entry = packageByName.get(packageName);
    if (!entry) {
      throw new Error(`Pre-publish npm install smoke references unknown publishable package ${packageName}.`);
    }
    included.add(packageName);
    const peerMeta = entry.manifest.peerDependenciesMeta && typeof entry.manifest.peerDependenciesMeta === 'object'
      ? entry.manifest.peerDependenciesMeta
      : {};
    for (const section of DEPENDENCY_SECTIONS) {
      const deps = entry.manifest[section];
      if (!deps || typeof deps !== 'object') continue;
      for (const depName of Object.keys(deps)) {
        if (section === 'peerDependencies' && peerMeta[depName]?.optional === true) continue;
        if (packageByName.has(depName) && !included.has(depName)) {
          pending.push(depName);
        }
      }
    }
  }
  return [...included].sort();
}

/**
 * Return a shallow-cloned package manifest with internal candidate dependency
 * ranges rewritten to local `file:` tarballs. External dependencies (such as
 * `effect`, `alchemy`, and `typekro`) are preserved verbatim so npm resolves
 * them exactly as a real external consumer would.
 */
export function rewriteInternalTarballDependencies(manifest, tarballByName) {
  const updated = { ...manifest };
  for (const section of DEPENDENCY_SECTIONS) {
    const deps = manifest[section];
    if (!deps || typeof deps !== 'object') continue;
    const nextDeps = {};
    for (const [depName, range] of Object.entries(deps)) {
      const tarballPath = tarballByName.get(depName);
      nextDeps[depName] = tarballPath ? `file:${tarballPath}` : range;
    }
    updated[section] = nextDeps;
  }
  return updated;
}

/**
 * Ensure the synthetic consumer manifest declares only the scenario's entry
 * packages and never injects `overrides` or external dependency pins.
 */
export function buildConsumerManifest(scenario, tarballByName) {
  const dependencies = {};
  for (const packageName of scenario.entryPackages) {
    const tarballPath = tarballByName.get(packageName);
    if (!tarballPath) {
      throw new Error(`Missing packed tarball for scenario ${scenario.name} entry package ${packageName}.`);
    }
    dependencies[packageName] = `file:${tarballPath}`;
  }
  return {
    name: `archimancy-prepublish-smoke-${scenario.name}`,
    private: true,
    type: 'module',
    dependencies,
  };
}

function archiveSlug(packageName) {
  return packageName.replace(/^@/u, '').replaceAll('/', '-');
}

async function run(command, args, options = {}) {
  try {
    return await execFileAsync(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      timeout: options.timeout ?? 120_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    const output = [error?.stdout, error?.stderr].filter(Boolean).join('\n');
    const code = [error?.code, error?.signal].filter(Boolean).join('/');
    throw new Error(`${command} ${args.join(' ')} failed${code ? ` (${code})` : ''}${output ? `:\n${output}` : '.'}`);
  }
}

const PACK_CONCURRENCY = 8;

async function packAndRewriteCandidate(packageName, entry, rawPackDir, stagingDir, tarballByName, npmCache) {
  const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', rawPackDir, '.'], {
    cwd: entry.absoluteDir,
    env: { ...process.env, npm_config_cache: npmCache },
  });
  const [packed] = JSON.parse(stdout);
  if (!packed?.filename) {
    throw new Error(`${packageName}: npm pack did not return a tarball filename.`);
  }
  const extractDir = join(stagingDir, archiveSlug(packageName));
  await mkdir(extractDir, { recursive: true });
  await run('tar', ['-xzf', join(rawPackDir, packed.filename), '-C', extractDir]);

  const manifestPath = join(extractDir, 'package', 'package.json');
  const packedManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const rewritten = rewriteInternalTarballDependencies(packedManifest, tarballByName);
  await writeFile(manifestPath, `${JSON.stringify(rewritten, null, 2)}\n`);

  const targetTarball = tarballByName.get(packageName);
  await run('tar', ['-czf', targetTarball, '-C', extractDir, 'package']);
}

async function main() {
  const root = resolve(import.meta.dirname, '..');
  const packageByName = new Map();
  for (const packageDir of publicPackageNames) {
    const absoluteDir = join(root, 'packages', packageDir);
    const manifest = JSON.parse(await readFile(join(absoluteDir, 'package.json'), 'utf8'));
    if (typeof manifest.name !== 'string' || !manifest.name) {
      throw new Error(`packages/${packageDir}/package.json is missing a package name.`);
    }
    packageByName.set(manifest.name, { packageDir, absoluteDir, manifest });
  }

  const allEntryPackages = [...new Set(defaultScenarios.flatMap((scenario) => scenario.entryPackages))];
  const closure = collectCandidateClosure(packageByName, allEntryPackages);
  const workDir = await mkdtemp(join(tmpdir(), 'archimancy-prepublish-npm-'));
  const rawPackDir = join(workDir, 'raw-packs');
  const stagingDir = join(workDir, 'staging');
  const packDir = join(workDir, 'packs');
  const npmCache = join(workDir, 'npm-cache');
  const startedAt = Date.now();

  try {
    await mkdir(rawPackDir, { recursive: true });
    await mkdir(stagingDir, { recursive: true });
    await mkdir(packDir, { recursive: true });

    const tarballByName = new Map(
      closure.map((packageName) => [packageName, join(packDir, `${archiveSlug(packageName)}.tgz`)]),
    );

    // Pack candidate packages from built dist/ outputs, rewrite only internal
    // @archimancy/* edges to local tarballs, and leave external deps untouched.
    for (let index = 0; index < closure.length; index += PACK_CONCURRENCY) {
      const batch = closure.slice(index, index + PACK_CONCURRENCY);
      await Promise.all(batch.map((packageName) => {
        const entry = packageByName.get(packageName);
        if (!entry) throw new Error(`Missing metadata for ${packageName}.`);
        return packAndRewriteCandidate(packageName, entry, rawPackDir, stagingDir, tarballByName, npmCache);
      }));
    }
    console.log(`Pre-publish npm smoke: prepared ${closure.length} candidate tarball(s) in ${Date.now() - startedAt}ms.`);

    for (const scenario of defaultScenarios) {
      const scenarioStartedAt = Date.now();
      const consumerDir = join(workDir, `consumer-${scenario.name}`);
      await mkdir(consumerDir, { recursive: true });
      const consumerManifest = buildConsumerManifest(scenario, tarballByName);
      await writeFile(join(consumerDir, 'package.json'), `${JSON.stringify(consumerManifest, null, 2)}\n`);

      await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: consumerDir,
        timeout: 600_000,
        env: { ...process.env, npm_config_cache: npmCache },
      });

      const importScript = `${scenario.importSpecifiers
        .map((specifier) => `await import(${JSON.stringify(specifier)});`)
        .join('\n')}\nconsole.log('IMPORTS_OK');\n`;
      const probePath = join(consumerDir, 'probe.mjs');
      await writeFile(probePath, importScript);
      await run(process.execPath, [probePath], { cwd: consumerDir });

      if (scenario.runCliHelp) {
        await run(join(consumerDir, 'node_modules', '.bin', 'archimancy'), ['--help'], { cwd: consumerDir });
      }
      console.log(
        `Pre-publish npm smoke [${scenario.name}]: PASS (${scenario.importSpecifiers.length} import(s)${scenario.runCliHelp ? ' + CLI --help' : ''}, ${Date.now() - scenarioStartedAt}ms).`,
      );
    }

    console.log(`Pre-publish npm smoke: all ${defaultScenarios.length} scenario(s) passed in ${Date.now() - startedAt}ms.`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
