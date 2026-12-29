import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  assertPublicPublicationExcludesPrivatePackages,
  publicPublishOrderDirectories,
} from './publishable-packages.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_PUBLISH_CONCURRENCY = 4;
const MIN_PUBLISH_CONCURRENCY = 1;
const MAX_PUBLISH_CONCURRENCY = 6;
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_BASE_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 15_000;

const TRANSIENT_NPM_ERROR_PATTERN =
  /(?:\bE(?:429|500|502|503|504|CONNRESET|TIMEDOUT|AI_AGAIN|NOTFOUND|CONNREFUSED)\b|\b(?:429|500|502|503|504)\s+(?:Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b|\bstatus(?:\s+code)?[\s:=]+(?:429|500|502|503|504)\b|socket hang up|fetch failed)/iu;

const PERMANENT_NPM_ERROR_PATTERN =
  /(?:\bE(?:400|401|403|404|409|422|PUBLISHCONFLICT|NEEDAUTH)\b|PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN|You cannot publish over the previously published versions)/iu;

const CONFLICT_NPM_ERROR_PATTERN =
  /(?:\bE(?:PUBLISHCONFLICT|403)\b|You cannot publish over the previously published versions)/iu;

export function parsePublishConcurrency(raw = process.env.ARCHIMANCY_NPM_PUBLISH_CONCURRENCY) {
  if (raw === undefined || String(raw).trim() === '') return DEFAULT_PUBLISH_CONCURRENCY;
  const trimmed = String(raw).trim();
  if (!/^\d+$/u.test(trimmed)) {
    throw new Error(`ARCHIMANCY_NPM_PUBLISH_CONCURRENCY must be an integer between ${MIN_PUBLISH_CONCURRENCY} and ${MAX_PUBLISH_CONCURRENCY}.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < MIN_PUBLISH_CONCURRENCY || value > MAX_PUBLISH_CONCURRENCY) {
    throw new Error(`ARCHIMANCY_NPM_PUBLISH_CONCURRENCY must be an integer between ${MIN_PUBLISH_CONCURRENCY} and ${MAX_PUBLISH_CONCURRENCY}.`);
  }
  return value;
}

export function isTransientNpmError(diagnostic) {
  const text = String(diagnostic ?? '');
  if (PERMANENT_NPM_ERROR_PATTERN.test(text)) return false;
  return TRANSIENT_NPM_ERROR_PATTERN.test(text);
}

/**
 * Groups package directories into strictly acyclic topological publish layers
 * using mandatory internal dependencies (`dependencies`, `optionalDependencies`,
 * and non-optional `peerDependencies`). Every package appears exactly once.
 */
export function buildPublishLayers(packageEntries) {
  const order = packageEntries.map((entry) => entry.packageDir);
  const nameToDir = new Map();
  const depsByDir = new Map();

  for (const entry of packageEntries) {
    if (typeof entry.manifest?.name === 'string') {
      nameToDir.set(entry.manifest.name, entry.packageDir);
    }
  }

  for (const entry of packageEntries) {
    const manifest = entry.manifest ?? {};
    const peerMeta = manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === 'object'
      ? manifest.peerDependenciesMeta
      : {};
    const deps = new Set();
    for (const [sectionName, section] of [
      ['dependencies', manifest.dependencies],
      ['optionalDependencies', manifest.optionalDependencies],
      ['peerDependencies', manifest.peerDependencies],
    ]) {
      if (!section || typeof section !== 'object') continue;
      for (const depName of Object.keys(section)) {
        if (sectionName === 'peerDependencies' && peerMeta[depName]?.optional === true) continue;
        const depDir = nameToDir.get(depName);
        if (depDir && depDir !== entry.packageDir) deps.add(depDir);
      }
    }
    depsByDir.set(entry.packageDir, deps);
  }

  const placed = new Set();
  const layers = [];
  while (placed.size < order.length) {
    const layer = order.filter((dir) => !placed.has(dir) && [...(depsByDir.get(dir) ?? [])].every((dep) => placed.has(dep)));
    if (layer.length === 0) {
      const remaining = order.filter((dir) => !placed.has(dir));
      throw new Error(`PUBLISH_LAYER_CYCLE: mandatory internal dependency cycle detected among: ${remaining.join(', ')}`);
    }
    layers.push(layer);
    for (const dir of layer) placed.add(dir);
  }
  return layers;
}

export async function runWithConcurrency(items, concurrency, worker, options = {}) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array(items.length);
  let nextIndex = 0;
  let aborted = false;
  let hasError = false;
  let firstError;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      if (aborted) return;
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        const result = await worker(items[index], index);
        results[index] = result;
        if (options.shouldStop?.(result)) {
          aborted = true;
          return;
        }
      } catch (error) {
        aborted = true;
        if (!hasError) {
          firstError = error;
          hasError = true;
        }
        return;
      }
    }
  });

  await Promise.all(runners);
  if (hasError) throw firstError;
  return results.filter((entry) => entry !== undefined);
}

export async function publishLayers(layers, planByDir, publishOne, options = {}) {
  const concurrency = options.concurrency ?? DEFAULT_PUBLISH_CONCURRENCY;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const random = options.random ?? Math.random;
  const verifyPublished = options.verifyPublished;

  const publishWithRetry = async (item) => {
    if (item.action === 'skip') {
      return {
        packageDir: item.packageDir,
        status: 'passed',
        stdout: `Already published with matching integrity: ${item.identity.name}@${item.identity.version}\n`,
        stderr: '',
        attempts: 0,
      };
    }
    let lastResult;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const result = await publishOne(item.packageDir);
      lastResult = { ...result, attempts: attempt };
      if (result.status === 'passed') return lastResult;
      const diagnostic = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      // If a previous transient failure occurred after npm committed the tarball
      // but before the response arrived, a retry may receive 403/EPUBLISHCONFLICT.
      // Recover only when the live registry integrity matches this exact package.
      if (attempt > 1 && verifyPublished && item.identity && CONFLICT_NPM_ERROR_PATTERN.test(diagnostic)) {
        try {
          const existing = await verifyPublished(item.identity);
          if (existing && existing === item.identity.integrity) {
            return {
              ...lastResult,
              status: 'passed',
              stdout: `${result.stdout ?? ''}${result.stdout && !result.stdout.endsWith('\n') ? '\n' : ''}Already published with matching integrity after retry: ${item.identity.name}@${item.identity.version}\n`,
            };
          }
        } catch {
          // Fail closed with the publish conflict result below.
        }
        return lastResult;
      }
      if (attempt >= maxAttempts || !isTransientNpmError(diagnostic)) {
        return lastResult;
      }
      const delay = Math.min(MAX_RETRY_DELAY_MS, baseDelayMs * (2 ** (attempt - 1))) + Math.floor(random() * 250);
      await sleep(delay);
    }
    return lastResult;
  };

  const results = [];
  for (const layer of layers) {
    const items = layer.map((dir) => planByDir.get(dir)).filter(Boolean);
    const layerResults = await runWithConcurrency(items, concurrency, publishWithRetry, {
      shouldStop: (result) => result.status === 'failed',
    });
    results.push(...layerResults);
    if (layerResults.some((result) => result.status === 'failed')) {
      break;
    }
  }
  return results;
}

async function main() {
  const npmCache = resolve('node_modules/.cache/archimancy-npm-publish');
  await mkdir(npmCache, { recursive: true });

  const packageDirs = publicPublishOrderDirectories;
  await assertPublicPublicationExcludesPrivatePackages(packageDirs);

  const dryRun = process.argv.includes('--dry-run');
  const concurrency = parsePublishConcurrency();

  const packageEntries = await Promise.all(
    packageDirs.map(async (packageDir) => ({
      packageDir,
      manifest: JSON.parse(await readFile(`${packageDir}/package.json`, 'utf8')),
    })),
  );
  const layers = buildPublishLayers(packageEntries);

  const publishPackage = async (packageDir) => {
    const manifest = JSON.parse(await readFile(`${packageDir}/package.json`, 'utf8'));
    if (manifest.private === true || manifest.publishConfig?.access !== 'public') {
      throw new Error(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: refusing to publish private or non-public package ${packageDir}.`);
    }
    const args = ['publish', '--access', 'public'];
    if (dryRun) {
      args.push('--dry-run');
    }

    try {
      const { stdout, stderr } = await execFileAsync('npm', args, { cwd: packageDir, env: { ...process.env, npm_config_cache: npmCache }, maxBuffer: 10 * 1024 * 1024 });
      return { packageDir, status: 'passed', stdout, stderr };
    } catch (error) {
      return {
        packageDir,
        status: 'failed',
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? String(error),
      };
    }
  };

  const packageIdentity = async (packageDir) => {
    const manifest = JSON.parse(await readFile(`${packageDir}/package.json`, 'utf8'));
    const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '.'], { cwd: packageDir, env: { ...process.env, npm_config_cache: npmCache }, maxBuffer: 10 * 1024 * 1024 });
    const [pack] = JSON.parse(stdout);
    if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string' || typeof pack?.integrity !== 'string') {
      throw new Error(`${packageDir}: package identity or packed integrity is missing.`);
    }
    return { packageDir, name: manifest.name, version: manifest.version, integrity: pack.integrity };
  };

  const publishedIntegrity = async (identity) => {
    for (let attempt = 1; attempt <= DEFAULT_MAX_ATTEMPTS; attempt += 1) {
      try {
        const { stdout } = await execFileAsync('npm', ['view', `${identity.name}@${identity.version}`, 'dist.integrity', '--json'], { env: { ...process.env, npm_config_cache: npmCache }, maxBuffer: 10 * 1024 * 1024 });
        const integrity = JSON.parse(stdout);
        if (typeof integrity !== 'string' || integrity.length === 0) throw new Error(`${identity.name}@${identity.version}: registry response has no dist.integrity.`);
        return integrity;
      } catch (error) {
        const diagnostic = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}\n${error instanceof Error ? error.message : String(error)}`;
        if (/E404|not found/i.test(diagnostic)) return undefined;
        if (attempt < DEFAULT_MAX_ATTEMPTS && isTransientNpmError(diagnostic)) {
          const delay = Math.min(MAX_RETRY_DELAY_MS, DEFAULT_BASE_DELAY_MS * (2 ** (attempt - 1))) + Math.floor(Math.random() * 250);
          await new Promise((done) => setTimeout(done, delay));
          continue;
        }
        throw error;
      }
    }
    return undefined;
  };

  const planByDir = new Map();
  if (dryRun) {
    for (const packageDir of packageDirs) {
      planByDir.set(packageDir, { packageDir, action: 'publish' });
    }
  } else {
    // Preflight every immutable version before mutating the registry. Existing
    // packages are recoverable only when their bytes match this release exactly.
    const identities = await runWithConcurrency(packageDirs, concurrency, (packageDir) => packageIdentity(packageDir));
    const existingEntries = await runWithConcurrency(identities, concurrency, async (identity) => ({
      identity,
      existing: await publishedIntegrity(identity),
    }));
    for (const { identity, existing } of existingEntries) {
      if (existing && existing !== identity.integrity) {
        throw new Error(`${identity.name}@${identity.version} already exists with integrity ${existing}, but this release packs as ${identity.integrity}. Refusing an ambiguous partial-release recovery.`);
      }
      planByDir.set(identity.packageDir, { packageDir: identity.packageDir, action: existing ? 'skip' : 'publish', identity });
    }
  }

  console.log(`Publishing ${packageDirs.length} packages across ${layers.length} topological layer(s) (concurrency=${concurrency}).`);
  const results = await publishLayers(layers, planByDir, publishPackage, {
    concurrency,
    ...(dryRun ? {} : { verifyPublished: publishedIntegrity }),
  });

  for (const { packageDir, status, stdout, stderr } of results) {
    console.log(`${dryRun ? 'Dry-run publish' : 'Publish'} ${status}: ${packageDir}`);
    if (stdout) {
      process.stdout.write(stdout);
    }
    if (stderr) {
      process.stderr.write(stderr);
    }
  }

  const failed = results.filter((result) => result.status === 'failed');
  if (failed.length > 0) {
    console.error(`Failed to ${dryRun ? 'dry-run publish' : 'publish'} ${failed.length} package(s):`);
    for (const { packageDir } of failed) {
      console.error(`- ${packageDir}`);
    }
    process.exit(1);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
