import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  assertPublicPublicationExcludesPrivatePackages,
  publicPackageDirectories,
} from './publishable-packages.mjs';

const execFileAsync = promisify(execFile);
const PACK_DRY_RUN_CONCURRENCY = 4;
const npmCache = resolve('node_modules/.cache/archimancy-npm-pack');
await mkdir(npmCache, { recursive: true });

const publishablePackages = publicPackageDirectories;
if (process.env.ARCHIMANCY_SKIP_PACKAGE_BUILD === '1') {
  const missing = publishablePackages.filter((packageDir) => !existsSync(`${packageDir}/dist/.archimancy-build-provenance.json`));
  if (missing.length > 0) {
    throw new Error(`ARCHIMANCY_SKIP_PACKAGE_BUILD=1 requires prebuilt dist/.archimancy-build-provenance.json in every publishable package; missing: ${missing.join(', ')}`);
  }
} else {
  const buildArgs = process.versions.bun === undefined
    ? ['--max-old-space-size=8192', 'scripts/build-publishable-packages.mjs']
    : ['scripts/build-publishable-packages.mjs'];
  await execFileAsync(process.execPath, buildArgs);
}

await assertPublicPublicationExcludesPrivatePackages(publishablePackages);

const results = new Array(publishablePackages.length);
let nextIndex = 0;
let firstError;

await Promise.all(
  Array.from({ length: Math.min(PACK_DRY_RUN_CONCURRENCY, publishablePackages.length) }, async () => {
    while (firstError === undefined) {
      const index = nextIndex;
      if (index >= publishablePackages.length) return;
      nextIndex += 1;
      const packageDir = publishablePackages[index];
      try {
        const manifest = JSON.parse(await readFile(`${packageDir}/package.json`, 'utf8'));
        const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '.'], {
          cwd: packageDir,
          env: { ...process.env, npm_config_cache: npmCache },
          maxBuffer: 10 * 1024 * 1024,
        });
        const [packResult] = JSON.parse(stdout);
        const files = new Set((packResult?.files ?? []).map((file) => file.path));
        const packageFailures = [];

        requirePackedFile(packageFailures, manifest.name, files, 'package.json');
        requirePackedFile(packageFailures, manifest.name, files, 'dist/.archimancy-build-provenance.json');
        requireSomePackedFile(packageFailures, manifest.name, files, 'dist/');

        for (const target of exportTargets(manifest.exports)) {
          requirePackedTarget(packageFailures, manifest.name, files, stripDotSlash(target));
        }

        for (const target of Object.values(manifest.bin ?? {})) {
          requirePackedFile(packageFailures, manifest.name, files, stripDotSlash(target));
        }

        results[index] = {
          line: `${manifest.name}: ${packResult.filename} (${packResult.files.length} files, ${packResult.unpackedSize} bytes unpacked)`,
          failures: packageFailures,
        };
      } catch (error) {
        firstError = error;
        return;
      }
    }
  }),
);

if (firstError !== undefined) {
  throw firstError;
}

const failures = [];
for (const result of results) {
  console.log(result.line);
  failures.push(...result.failures);
}

if (failures.length > 0) {
  console.error('Package publish dry-run failed:');
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

function requirePackedFile(failuresList, packageName, files, path) {
  if (!files.has(path)) {
    failuresList.push(`${packageName}: npm pack output is missing ${path}`);
  }
}

function requirePackedTarget(failuresList, packageName, files, path) {
  if (!path.includes('*')) {
    requirePackedFile(failuresList, packageName, files, path);
    return;
  }
  const matcher = wildcardPathMatcher(path);
  for (const file of files) {
    if (matcher.test(file)) {
      return;
    }
  }
  failuresList.push(`${packageName}: npm pack output is missing files matching ${path}`);
}

function requireSomePackedFile(failuresList, packageName, files, prefix) {
  for (const file of files) {
    if (file.startsWith(prefix)) {
      return;
    }
  }
  failuresList.push(`${packageName}: npm pack output is missing files under ${prefix}`);
}

function exportTargets(exports) {
  if (!exports) {
    return [];
  }
  if (typeof exports === 'string') {
    return [exports];
  }
  if (typeof exports !== 'object' || Array.isArray(exports)) {
    return [];
  }
  return Object.values(exports).flatMap((value) => {
    if (typeof value === 'string') {
      return [value];
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return exportTargets(value);
    }
    return [];
  });
}

function stripDotSlash(path) {
  return path.startsWith('./') ? path.slice(2) : path;
}

function wildcardPathMatcher(path) {
  return new RegExp(`^${path.split('*').map(escapeRegex).join('[^/]+')}$`);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
