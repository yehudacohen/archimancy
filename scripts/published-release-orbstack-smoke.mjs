import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { publicPackageNames } from './publishable-packages.mjs';

const execFileAsync = promisify(execFile);
const defaultRegistry = 'https://registry.npmjs.org';
const defaultPollIntervalMs = 15_000;
const defaultPropagationTimeoutMs = 600_000;
const defaultRequestTimeoutMs = 15_000;
const defaultCheckConcurrency = 12;
const defaultInstallRetryDelaysMs = [10_000, 20_000, 30_000, 45_000];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Matches npm `ETARGET` / `notarget` failures strictly for a just-published
 * Archimancy package at `version` so transient CDN edge-PoP lag is retried
 * without masking third-party `ETARGET`, `ERESOLVE`, auth, or network errors.
 */
export function matchPublishedPackageETarget(errorMessage, version) {
  if (typeof errorMessage !== 'string' || typeof version !== 'string' || !version) {
    return undefined;
  }
  if (!/\b(?:ETARGET|notarget)\b/u.test(errorMessage)) {
    return undefined;
  }
  const escapedVersion = escapeRegExp(version);
  const pattern = new RegExp(
    `No matching version found for ((?:@archimancy\\/[^@\\s]+|create-archimancy)@${escapedVersion})(?=$|[\\s.,;:)])`,
    'u',
  );
  return pattern.exec(errorMessage)?.[1];
}

/**
 * Matches npm `E404` / `404 Not Found` tarball download failures strictly for
 * a just-published Archimancy package at `version` so transient CDN edge-PoP
 * lag after the packument propagates is retried without masking missing
 * third-party packages, wrong versions, auth, or network errors.
 */
export function matchPublishedPackageE404(errorMessage, version) {
  if (typeof errorMessage !== 'string' || typeof version !== 'string' || !version) {
    return undefined;
  }
  if (!/\bE404\b/u.test(errorMessage) && !/\b404 Not Found\b/u.test(errorMessage)) {
    return undefined;
  }
  const escapedVersion = escapeRegExp(version);
  const scopedTarball = new RegExp(
    `GET\\s+https?:\\/\\/[^\\s]+\\/@archimancy(?:\\/|%2[fF])([a-z0-9._-]+)\\/-\\/\\1-${escapedVersion}\\.tgz(?=$|[\\s.,;:)?#])`,
    'u',
  );
  const scopedMatch = scopedTarball.exec(errorMessage);
  if (scopedMatch?.[1]) {
    return `@archimancy/${scopedMatch[1]}@${version}`;
  }
  const unscopedTarball = new RegExp(
    `GET\\s+https?:\\/\\/[^\\s]+\\/create-archimancy\\/-\\/create-archimancy-${escapedVersion}\\.tgz(?=$|[\\s.,;:)?#])`,
    'u',
  );
  if (unscopedTarball.test(errorMessage)) {
    return `create-archimancy@${version}`;
  }
  return undefined;
}

export async function installPublishedPackagesWithRetry({
  workDir,
  npmCache,
  version,
  retryDelaysMs = defaultInstallRetryDelaysMs,
  runImpl = run,
  rmImpl = (target) => rm(target, { recursive: true, force: true }),
  sleepImpl = (ms) => new Promise((done) => setTimeout(done, ms)),
  log = (message) => console.log(message),
}) {
  const maxAttempts = retryDelaysMs.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await runImpl('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: workDir,
        timeout: 900_000,
        env: { ...process.env, npm_config_cache: npmCache },
      });
      return { attempts: attempt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const etargetPackage = matchPublishedPackageETarget(message, version);
      const e404Package = etargetPackage ? undefined : matchPublishedPackageE404(message, version);
      const matchedPackage = etargetPackage ?? e404Package;
      const matchedCode = etargetPackage ? 'ETARGET' : 'E404';
      if (!matchedPackage || attempt >= maxAttempts) {
        throw error;
      }
      const delayMs = retryDelaysMs[attempt - 1];
      log(
        `Retrying npm install after transient ${matchedCode} for ${matchedPackage} (attempt ${attempt}/${maxAttempts}, waiting ${delayMs}ms)...`,
      );
      await Promise.all([
        rmImpl(npmCache),
        rmImpl(join(workDir, 'node_modules')),
        rmImpl(join(workDir, 'package-lock.json')),
      ]);
      await sleepImpl(delayMs);
    }
  }
  throw new Error(`npm install failed for ${version} after ${maxAttempts} attempt(s).`);
}

function packageRegistryUrl(registry, packageName) {
  const base = registry.replace(/\/+$/u, '');
  const encodedName = packageName.startsWith('@')
    ? packageName.replace('/', '%2F')
    : encodeURIComponent(packageName);
  return `${base}/${encodedName}`;
}

function packumentHasVersion(doc, version) {
  return (
    doc !== null
    && typeof doc === 'object'
    && doc.versions !== null
    && typeof doc.versions === 'object'
    && Object.prototype.hasOwnProperty.call(doc.versions, version)
  );
}

export async function resolvePublishablePackageNames(rootDir = resolve(process.cwd())) {
  const names = [];
  for (const packageDir of publicPackageNames) {
    const manifest = JSON.parse(await readFile(join(rootDir, 'packages', packageDir, 'package.json'), 'utf8'));
    if (typeof manifest.name !== 'string' || !manifest.name) {
      throw new Error(`packages/${packageDir}/package.json is missing a package name.`);
    }
    names.push(manifest.name);
  }
  return names;
}

async function probeTarballUrl(tarballUrl, requestTimeoutMs, fetchImpl) {
  let parsed;
  try {
    parsed = new URL(tarballUrl);
  } catch {
    return { fatal: true, detail: `invalid tarball URL: ${tarballUrl}` };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { fatal: true, detail: `unsupported tarball URL protocol: ${parsed.protocol}` };
  }
  const attemptRequest = async (method, headers) => {
    const response = await fetchImpl(tarballUrl, {
      method,
      ...(headers ? { headers } : {}),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    try {
      return { ok: response.ok, status: response.status };
    } finally {
      await response.body?.cancel?.().catch(() => {});
    }
  };
  let result = await attemptRequest('HEAD');
  if (result.status === 405 || result.status === 501) {
    result = await attemptRequest('GET', { range: 'bytes=0-0' });
  }
  if (result.ok) {
    return { ready: true };
  }
  if (result.status === 404 || result.status === 429 || (result.status >= 500 && result.status < 600)) {
    return { ready: false, detail: `tarball HTTP ${result.status}` };
  }
  return { fatal: true, detail: `tarball HTTP ${result.status} (${tarballUrl})` };
}

export async function waitForPublishedPackages({
  packages,
  version,
  registry = process.env.npm_config_registry ?? defaultRegistry,
  pollIntervalMs = parsePositiveInt(process.env.ARCHIMANCY_REGISTRY_POLL_INTERVAL_MS, defaultPollIntervalMs),
  timeoutMs = parsePositiveInt(process.env.ARCHIMANCY_REGISTRY_TIMEOUT_MS, defaultPropagationTimeoutMs),
  requestTimeoutMs = parsePositiveInt(process.env.ARCHIMANCY_REGISTRY_REQUEST_TIMEOUT_MS, defaultRequestTimeoutMs),
  concurrency = defaultCheckConcurrency,
  fetchImpl = globalThis.fetch,
  sleepImpl = (ms) => new Promise((done) => setTimeout(done, ms)),
  nowImpl = () => Date.now(),
  log = (message) => console.log(message),
}) {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('waitForPublishedPackages requires at least one package name.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('waitForPublishedPackages requires a fetch implementation.');
  }
  const started = nowImpl();
  const remaining = new Set(packages);
  const lastErrors = new Map();
  let attempts = 0;

  while (remaining.size > 0) {
    attempts += 1;
    const pending = [...remaining];
    for (let index = 0; index < pending.length; index += concurrency) {
      const batch = pending.slice(index, index + concurrency);
      let fatalError;
      await Promise.all(batch.map(async (packageName) => {
        const url = packageRegistryUrl(registry, packageName);
        let tarballUrl;
        try {
          const response = await fetchImpl(url, {
            method: 'GET',
            headers: { accept: 'application/vnd.npm.install-v1+json' },
            signal: AbortSignal.timeout(requestTimeoutMs),
          });
          try {
            if (response.ok) {
              let doc;
              try {
                doc = await response.json();
              } catch (error) {
                lastErrors.set(
                  packageName,
                  `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
                );
                return;
              }
              if (packumentHasVersion(doc, version)) {
                const candidate = doc.versions[version]?.dist?.tarball;
                tarballUrl = typeof candidate === 'string' && candidate.length > 0 ? candidate : undefined;
                if (!tarballUrl) {
                  remaining.delete(packageName);
                  lastErrors.delete(packageName);
                  return;
                }
              } else {
                lastErrors.set(packageName, `HTTP ${response.status} (missing ${version} in install packument)`);
                return;
              }
            } else {
              lastErrors.set(packageName, `HTTP ${response.status}`);
              return;
            }
          } finally {
            await response.body?.cancel?.().catch(() => {});
          }
          const tarballCheck = await probeTarballUrl(tarballUrl, requestTimeoutMs, fetchImpl);
          if (tarballCheck.fatal) {
            fatalError ??= new Error(
              `Non-retryable tarball failure for ${packageName}@${version}: ${tarballCheck.detail}`,
            );
            return;
          }
          if (tarballCheck.ready) {
            remaining.delete(packageName);
            lastErrors.delete(packageName);
          } else {
            lastErrors.set(packageName, tarballCheck.detail);
          }
        } catch (error) {
          lastErrors.set(packageName, error instanceof Error ? error.message : String(error));
        }
      }));
      if (fatalError) {
        throw fatalError;
      }
    }

    if (remaining.size === 0) {
      const elapsedMs = Math.max(0, nowImpl() - started);
      return { checked: packages.length, attempts, elapsedMs };
    }

    const elapsedMs = Math.max(0, nowImpl() - started);
    if (elapsedMs >= timeoutMs) {
      const missing = [...remaining]
        .sort()
        .map((packageName) => `${packageName}@${version} (${lastErrors.get(packageName) ?? 'unknown'})`);
      throw new Error(
        `Timed out after ${elapsedMs}ms (${attempts} attempt(s)) waiting for ${remaining.size} package(s) to propagate on ${registry.replace(/\/+$/u, '')}:\n- ${missing.join('\n- ')}`,
      );
    }

    log(`Waiting for ${remaining.size}/${packages.length} published package(s) at ${version} on ${registry.replace(/\/+$/u, '')} (attempt ${attempts}, next check in ${pollIntervalMs}ms)...`);
    await sleepImpl(Math.min(pollIntervalMs, Math.max(0, timeoutMs - elapsedMs)));
  }

  return { checked: packages.length, attempts, elapsedMs: Math.max(0, nowImpl() - started) };
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

let root = resolve(process.cwd());
let version = '';
let workDir = '';
let kubernetesDir = '';
let npmCache = '';

async function main() {
  root = resolve(process.cwd());
  const workspaceManifest = JSON.parse(await readFile(join(root, 'packages/archimancy/package.json'), 'utf8'));
  const requestedVersion = argument('--version') ?? process.env.ARCHIMANCY_PUBLISHED_VERSION ?? workspaceManifest.version;
  version = requestedVersion.startsWith('v') ? requestedVersion.slice(1) : requestedVersion;
  const buildOnly = process.argv.includes('--build-only');
  const candidate = process.argv.includes('--candidate');
  const expectedContext = argument('--context') ?? process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack';
  const namespace = 'archimancy-release-smoke';
  const crd = 'works.smoke.archimancy.com';
  const deployment = 'published-host-smoke';
  workDir = await mkdtemp(join(tmpdir(), `archimancy-published-${version}-`));
  const outDir = join(workDir, 'dist');
  kubernetesDir = join(outDir, 'kubernetes');
  npmCache = join(workDir, 'npm-cache');
  let contextValidated = false;
  let failure;

  try {
    let context;
    if (!buildOnly) {
      context = (await run('kubectl', ['config', 'current-context'])).stdout.trim();
      if (context !== expectedContext) {
        throw new Error(`Refusing live release smoke: expected kubectl context ${expectedContext}, got ${context || '<empty>'}.`);
      }
      contextValidated = true;
    }

    if (!candidate) {
      const packages = await resolvePublishablePackageNames(root);
      const propagated = await waitForPublishedPackages({ packages, version });
      console.log(`All ${propagated.checked} published package(s) appeared in install packuments at ${version} after ${propagated.attempts} attempt(s) (${propagated.elapsedMs}ms).`);
    }

    const dependencies = candidate
      ? await packCandidatePackages()
      : {
          '@archimancy/archimancy': version,
          '@archimancy/cli': version,
        };
  await writeFile(join(workDir, 'package.json'), `${JSON.stringify({
    name: 'archimancy-published-release-smoke',
    private: true,
    type: 'module',
    dependencies,
  }, null, 2)}\n`);
  if (candidate) {
    await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: workDir,
      timeout: 900_000,
      env: { ...process.env, npm_config_cache: npmCache },
    });
  } else {
    await installPublishedPackagesWithRetry({ workDir, npmCache, version });
  }

  const packageBridgePath = join(workDir, 'package-bridge.mjs');
  await writeFile(packageBridgePath, `import {
  openApiLocalNativeOperationController,
  projectApiLocalNativeRuntimeCapabilities,
} from '@archimancy/server/local-native-operation-api';
if (
  typeof openApiLocalNativeOperationController !== 'function'
  || typeof projectApiLocalNativeRuntimeCapabilities !== 'function'
) throw new Error('The installed CLI/server package bridge is incomplete.');
`);
  await run(process.execPath, [packageBridgePath], { cwd: workDir });

  const entrypoint = join(workDir, 'operator.ts');
  await writeFile(entrypoint, `import { sdk } from '@archimancy/archimancy/operator';

const Work = sdk.crd({
  apiVersion: 'smoke.archimancy.com/v1alpha1',
  kind: 'Work',
  spec: {
    kind: 'jsonSchema',
    ref: { kind: 'jsonSchema', exportName: 'WorkSpec' },
    schema: { type: 'object', additionalProperties: false, properties: {} },
  },
  status: {
    kind: 'jsonSchema',
    ref: { kind: 'jsonSchema', exportName: 'WorkStatus' },
    schema: { type: 'object', properties: { phase: { type: 'string' } } },
  },
});

export const publishedHostSmoke = sdk.operator({
  name: '${deployment}',
  deployment: { namespace: '${namespace}' },
  resources: { Work },
  handlers: [Work.on.reconcile((work) => { work.status.phase = 'Ready'; })],
});
`);

  const executable = join(workDir, 'node_modules/.bin/archimancy');
  await run(executable, ['build', entrypoint, '--out-dir', outDir, '--operator-name', deployment], { cwd: workDir, timeout: 300_000 });

  const manifest = JSON.parse(await readFile(join(outDir, 'operator-manifest.json'), 'utf8'));
  const baseImage = imageRefString(manifest.spec?.container?.baseImage);
  if (baseImage !== `ghcr.io/yehudacohen/archimancy-operator-host:v${version}`) {
    throw new Error(`Published compiler ${version} emitted an unexpected operator-host image: ${baseImage || '<missing>'}.`);
  }
  const dockerfile = await readFile(join(outDir, 'Dockerfile.archimancy-runtime'), 'utf8');
  if (!dockerfile.startsWith(`ARG ARCHIMANCY_BASE_IMAGE=${baseImage}\nFROM \${ARCHIMANCY_BASE_IMAGE}\n`)) {
    throw new Error(`Generated Dockerfile does not default to manifest base image ${baseImage}.`);
  }
  const buildBaseImage = candidate
    ? process.env.ARCHIMANCY_CANDIDATE_HOST_IMAGE ?? 'ghcr.io/yehudacohen/archimancy-operator-host:dev'
    : baseImage;
  let resolvedHost;
  if (candidate && !process.env.ARCHIMANCY_CANDIDATE_HOST_IMAGE) {
    await run('docker', ['build', '--file', join(root, 'Dockerfile.operator-host'), '--tag', buildBaseImage, root], { cwd: root, timeout: 600_000 });
    resolvedHost = (await run('docker', ['image', 'inspect', buildBaseImage, '--format', '{{.Id}}'], { cwd: workDir })).stdout.trim();
  } else {
    await run('docker', ['pull', buildBaseImage], { cwd: workDir, timeout: 300_000 });
    const inspected = await run('docker', ['image', 'inspect', buildBaseImage, '--format', '{{json .RepoDigests}}'], { cwd: workDir });
    const repoDigests = JSON.parse(inspected.stdout);
    const expectedDigest = candidate
      ? /@sha256:[a-f0-9]{64}$/
      : /^ghcr\.io\/yehudacohen\/archimancy-operator-host@sha256:[a-f0-9]{64}$/;
    resolvedHost = Array.isArray(repoDigests)
      ? repoDigests.find((value) => expectedDigest.test(value))
      : undefined;
    if (!resolvedHost) throw new Error(`Published host ${buildBaseImage} did not resolve to an immutable public digest.`);
  }

  const operatorImage = imageRefString(manifest.spec?.container?.image);
  if (!operatorImage) throw new Error('Published compiler did not emit an operator image reference.');
  await run('docker', ['build', '--build-arg', `ARCHIMANCY_BASE_IMAGE=${buildBaseImage}`, '--file', join(outDir, 'Dockerfile.archimancy-runtime'), '--tag', operatorImage, outDir], { cwd: workDir, timeout: 300_000 });

  if (buildOnly) {
    console.log(`${candidate ? 'Packed candidate' : 'Published'} Archimancy ${version} clean-install build smoke passed with declared ${baseImage} and tested ${buildBaseImage} (${resolvedHost}).`);
    process.exitCode = 0;
  } else {
    await cleanCluster();
    await run('kubectl', ['create', 'namespace', namespace]);
    for (const file of (await readdir(kubernetesDir)).filter((candidate) => candidate.endsWith('.yaml')).sort()) {
      await run('kubectl', ['apply', '--server-side', '--field-manager=archimancy-release-smoke', '--filename', join(kubernetesDir, file)]);
    }
    await run('kubectl', ['wait', `crd/${crd}`, '--for=condition=Established', '--timeout=60s']);
    await run('kubectl', ['rollout', 'status', `deployment/${deployment}`, '--namespace', namespace, '--timeout=180s']);

    const instancePath = join(workDir, 'work.yaml');
    await writeFile(instancePath, `apiVersion: smoke.archimancy.com/v1alpha1
kind: Work
metadata:
  name: proof
  namespace: ${namespace}
spec: {}
`);
    await run('kubectl', ['apply', '--server-side', '--field-manager=archimancy-release-smoke', '--filename', instancePath]);
    await run('kubectl', ['wait', 'work/proof', '--namespace', namespace, '--for=jsonpath={.status.phase}=Ready', '--timeout=180s']);

    console.log(`${candidate ? 'Packed candidate' : 'Published'} Archimancy ${version} clean-install smoke passed on ${context} with declared ${baseImage} and tested ${buildBaseImage} (${resolvedHost}).`);
  }
} catch (error) {
  const diagnostics = contextValidated ? await Promise.allSettled([
    run('kubectl', ['get', 'all', '--namespace', namespace, '--ignore-not-found=true', '--output=wide']),
    run('kubectl', ['get', 'crd', crd, '--ignore-not-found=true', '--output=yaml']),
    run('kubectl', ['logs', '--namespace', namespace, '--selector', `app.kubernetes.io/name=${deployment}`, '--all-containers=true', '--tail=500']),
    run('kubectl', ['get', 'events', '--namespace', namespace, '--sort-by=.lastTimestamp']),
  ]) : [];
  failure = new Error(`${error instanceof Error ? error.message : String(error)}\n${diagnostics.map(formatDiagnostic).join('\n')}`);
}

let cleanupFailure;
if (contextValidated) {
  try {
    await cleanCluster();
  } catch (error) {
    cleanupFailure = error instanceof Error ? error : new Error(String(error));
  }
}
await rm(workDir, { recursive: true, force: true });
if (failure && cleanupFailure) {
  throw new Error(`${failure.message}\nRelease smoke cleanup also failed: ${cleanupFailure.message}`);
}
if (failure) throw failure;
if (cleanupFailure) throw cleanupFailure;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function imageRefString(ref) {
  if (!ref || typeof ref.repository !== 'string') return '';
  const tagged = `${ref.registry ? `${ref.registry}/` : ''}${ref.repository}${ref.tag ? `:${ref.tag}` : ''}`;
  return ref.digest ? `${tagged}@${ref.digest}` : tagged;
}

async function packCandidatePackages() {
  const packageByName = new Map();
  for (const packageDir of publicPackageNames) {
    const manifest = JSON.parse(await readFile(join(root, 'packages', packageDir, 'package.json'), 'utf8'));
    packageByName.set(manifest.name, { packageDir, manifest });
  }
  const packageDirs = [];
  const pending = ['@archimancy/archimancy', '@archimancy/cli'];
  const included = new Set();
  while (pending.length > 0) {
    const packageName = pending.shift();
    if (!packageName || included.has(packageName)) continue;
    const candidatePackage = packageByName.get(packageName);
    if (!candidatePackage) throw new Error(`Candidate package closure contains unknown package ${packageName}.`);
    included.add(packageName);
    packageDirs.push(candidatePackage.packageDir);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dependencyName of Object.keys(candidatePackage.manifest[field] ?? {})) {
        if (packageByName.has(dependencyName)) pending.push(dependencyName);
      }
    }
  }
  const packDir = join(workDir, 'packs');
  await mkdir(packDir, { recursive: true });
  await run(process.execPath, [join(root, 'scripts/build-publishable-packages.mjs')], { cwd: root, timeout: 300_000 });
  const dependencies = {};
  for (const packageDir of packageDirs) {
    const cwd = join(root, 'packages', packageDir);
    const packageManifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
    const result = await run('npm', ['pack', '--json', '--pack-destination', packDir, '.'], {
      cwd,
      timeout: 120_000,
      env: { ...process.env, npm_config_cache: npmCache },
    });
    const [pack] = JSON.parse(result.stdout);
    if (!pack?.filename) throw new Error(`${packageManifest.name}: npm pack did not produce a filename.`);
    dependencies[packageManifest.name] = `file:${join(packDir, pack.filename)}`;
  }
  return dependencies;
}

async function cleanCluster(namespace = 'archimancy-release-smoke', crd = 'works.smoke.archimancy.com') {
  const crdResult = await run('kubectl', ['get', 'crd', crd, '--ignore-not-found=true', '--output=name']);
  if (crdResult.stdout.trim()) {
    await run('kubectl', ['delete', 'work/proof', '--namespace', namespace, '--ignore-not-found=true', '--wait=true', '--timeout=60s']);
  }
  if (await pathExists(kubernetesDir)) {
    await run('kubectl', ['delete', '--filename', kubernetesDir, '--ignore-not-found=true', '--wait=false']);
  } else if (crdResult.stdout.trim()) {
    await run('kubectl', ['delete', 'crd', crd, '--ignore-not-found=true', '--wait=false']);
  }
  await waitForCrdDeleted();
  await run('kubectl', ['delete', 'namespace', namespace, '--ignore-not-found=true', '--wait=false']);
  await waitForNamespaceDeleted();
}

async function waitForCrdDeleted(crd = 'works.smoke.archimancy.com') {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    const result = await run('kubectl', ['get', 'crd', crd, '--ignore-not-found=true', '--output=name']);
    if (result.stdout.trim() === '') return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  const remaining = await run('kubectl', ['get', 'works.smoke.archimancy.com', '--all-namespaces', '--ignore-not-found=true', '--output=name']);
  if (remaining.stdout.trim()) {
    throw new Error(`Refusing to finalize crd/${crd}; smoke Work instances remain:\n${remaining.stdout}`);
  }
  // OrbStack's K3s CRD cleanup controller can retain this built-in finalizer
  // after an authoritative empty list. The escape hatch is limited to this
  // disposable release-smoke API and only runs after proving it has no instances.
  await run('kubectl', ['patch', 'crd', crd, '--type=merge', '--patch', '{"metadata":{"finalizers":[]}}']);
  await waitAbsent('crd', crd, 30_000);
}

async function waitForNamespaceDeleted(namespace = 'archimancy-release-smoke') {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    const result = await run('kubectl', ['get', 'namespace', namespace, '--ignore-not-found=true', '--output=name']);
    if (result.stdout.trim() === '') return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  // K3s can leave an otherwise-empty test namespace on its built-in finalizer.
  // Remove ephemeral control-plane objects, then prove every discoverable
  // namespaced resource type is empty before using the finalize subresource.
  await run('kubectl', ['delete', 'configmaps,events,serviceaccounts', '--all', '--namespace', namespace, '--ignore-not-found=true', '--wait=false']);
  await run('kubectl', ['delete', 'events.events.k8s.io', '--all', '--namespace', namespace, '--ignore-not-found=true', '--wait=false']);
  const resourceTypes = (await run('kubectl', ['api-resources', '--verbs=list', '--namespaced', '--output=name'])).stdout
    .split('\n')
    .map((value) => value.trim())
    .filter(Boolean);
  const remaining = resourceTypes.length > 0
    ? await run('kubectl', ['get', resourceTypes.join(','), '--namespace', namespace, '--ignore-not-found=true', '--output=name'], { timeout: 180_000 })
    : { stdout: '' };
  if (remaining.stdout.trim()) {
    throw new Error(`Refusing to finalize namespace/${namespace}; resources remain:\n${remaining.stdout}`);
  }

  const namespaceState = JSON.parse((await run('kubectl', ['get', 'namespace', namespace, '--output=json'])).stdout);
  namespaceState.spec = { ...(namespaceState.spec ?? {}), finalizers: [] };
  const finalizePath = join(workDir, 'namespace-finalize.json');
  await writeFile(finalizePath, JSON.stringify(namespaceState));
  await run('kubectl', ['replace', '--raw', `/api/v1/namespaces/${namespace}/finalize`, '--filename', finalizePath]);
  await waitAbsent('namespace', namespace, 30_000);
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function waitAbsent(kind, name, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await run('kubectl', ['get', kind, name, '--ignore-not-found=true', '--output=name']);
    if (result.stdout.trim() === '') return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Timed out waiting for ${kind}/${name} deletion.`);
}

async function run(command, args, options = {}) {
  try {
    return await execFileAsync(command, args, {
      cwd: options.cwd ?? root,
      env: options.env ?? process.env,
      timeout: options.timeout ?? 120_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    const output = [error?.stdout, error?.stderr].filter(Boolean).join('\n');
    const execution = [error?.code, error?.signal].filter(Boolean).join('/');
    throw new Error(`${command} ${args.join(' ')} failed${execution ? ` (${execution})` : ''}${output ? `:\n${output}` : '.'}`);
  }
}

function formatDiagnostic(result) {
  return result.status === 'fulfilled' ? `${result.value.stdout}\n${result.value.stderr}`.trim() : String(result.reason);
}
