import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Compiler integration files deliberately exercise full ComponentizeJS and TypeKro pipelines. Keep
// each release-gate process small and sequential so those suites cannot accumulate near Node's heap
// ceiling merely because they happened to hash into the same concurrent shard.
const shards = boundedInteger(process.env.ARCHIMANCY_TEST_SHARDS, 32, 'ARCHIMANCY_TEST_SHARDS');
const workers = boundedInteger(process.env.ARCHIMANCY_TEST_MAX_WORKERS, 1, 'ARCHIMANCY_TEST_MAX_WORKERS');
const startShard = boundedInteger(
  process.env.ARCHIMANCY_TEST_START_SHARD,
  1,
  'ARCHIMANCY_TEST_START_SHARD',
);
const endShard = boundedInteger(
  process.env.ARCHIMANCY_TEST_END_SHARD,
  shards,
  'ARCHIMANCY_TEST_END_SHARD',
);
if (startShard > endShard) {
  throw new Error('ARCHIMANCY_TEST_START_SHARD cannot exceed ARCHIMANCY_TEST_END_SHARD.');
}
if (endShard > shards) {
  throw new Error('ARCHIMANCY_TEST_END_SHARD cannot exceed ARCHIMANCY_TEST_SHARDS.');
}
const skipCompilerSuites = process.env.ARCHIMANCY_TEST_SKIP_COMPILER_SUITES === '1';
const onlyCompilerSuites = process.env.ARCHIMANCY_TEST_ONLY_COMPILER_SUITES === '1';
if (skipCompilerSuites && onlyCompilerSuites) {
  throw new Error('ARCHIMANCY_TEST_SKIP_COMPILER_SUITES and ARCHIMANCY_TEST_ONLY_COMPILER_SUITES cannot both be set.');
}
const maxOldSpaceSizeMb = boundedMemoryMb(
  process.env.ARCHIMANCY_TEST_MAX_OLD_SPACE_MB,
  8_192,
  'ARCHIMANCY_TEST_MAX_OLD_SPACE_MB',
);
const vitest = resolve('node_modules/vitest/vitest.mjs');

const rawAffectedPackages = process.env.ARCHIMANCY_TEST_AFFECTED_PACKAGES?.trim();
const affectedPackageTargets = (() => {
  if (!rawAffectedPackages || rawAffectedPackages === '*') return undefined;
  if (rawAffectedPackages === '__none__') return [];
  const dirs = [...new Set(rawAffectedPackages.split(',').map((entry) => entry.trim()).filter(Boolean))];
  return dirs
    .filter((dir) => /^[a-z0-9][a-z0-9-]*$/u.test(dir))
    .map((dir) => `packages/${dir}/test`)
    .filter((relPath) => existsSync(resolve(relPath)));
})();

const continueOnError = process.env.ARCHIMANCY_TEST_CONTINUE_ON_ERROR === '1';
const failedRuns = [];
if (!onlyCompilerSuites) {
  if (affectedPackageTargets && affectedPackageTargets.length === 0) {
    process.stdout.write('\nNo affected package test directories for this run; skipping shards.\n');
  } else {
    for (let shard = startShard; shard <= endShard; shard += 1) {
      process.stdout.write(`\nImplemented test shard ${shard}/${shards} (${workers} workers)\n`);
      const code = await run(process.execPath, [
        `--max-old-space-size=${maxOldSpaceSizeMb}`,
        vitest,
        'run',
        `--shard=${shard}/${shards}`,
        `--maxWorkers=${workers}`,
        '--exclude=packages/compiler/test/application-workflows.vertical.test.ts',
        '--exclude=packages/compiler/test/compiler-artifacts.vertical.test.ts',
        '--exclude=packages/compiler/test/application-reactive.vertical.test.ts',
        '--exclude=packages/compiler/test/selected-assembly-native-model.vertical.test.ts',
        '--exclude=packages/compiler/test/application-http-query-profile.vertical.test.ts',

        '--exclude=packages/compiler/test/application-http.vertical.test.ts',
        '--exclude=packages/vite/test/vite.vertical.test.ts',
        '--passWithNoTests',
        ...(affectedPackageTargets ?? []),
      ]);
      if (code !== 0) {
        if (!continueOnError) process.exit(code);
        failedRuns.push(`shard ${shard}/${shards} (exit ${code})`);
      }
    }
  }
}

if (!skipCompilerSuites) {
  for (const script of [
    'scripts/run-compiler-artifact-tests.mjs',
    'scripts/run-reactive-compiler-tests.mjs',
    'scripts/run-http-query-profile-tests.mjs',
    'scripts/run-http-compiler-tests.mjs',
    'scripts/run-vite-integration-tests.mjs',
    'scripts/run-workflow-compiler-tests.mjs',
  ]) {
    const code = await run(process.execPath, [resolve(script)]);
    if (code !== 0) {
      if (!continueOnError) process.exit(code);
      failedRuns.push(`${script} (exit ${code})`);
    }
  }
}
if (failedRuns.length > 0) {
  console.error(`\nFailed implemented test runs:\n${failedRuns.map(entry => `- ${entry}`).join('\n')}`);
  process.exit(1);
}

function boundedInteger(raw, fallback, name) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 32) {
    throw new Error(`${name} must be an integer between 1 and 32.`);
  }
  return value;
}

function boundedMemoryMb(raw, fallback, name) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1_024 || value > 16_384) {
    throw new Error(`${name} must be an integer between 1024 and 16384.`);
  }
  return value;
}

function run(command, args) {
  return new Promise((resolveCode, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptionsWithMemoryLimit(process.env.NODE_OPTIONS, maxOldSpaceSizeMb),
        TYPEKRO_LOG_LEVEL: process.env.TYPEKRO_LOG_LEVEL ?? 'fatal',
      },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`Implemented test shard terminated by ${signal}.`));
        return;
      }
      resolveCode(code ?? 1);
    });
  });
}

function nodeOptionsWithMemoryLimit(existing, memoryMb) {
  const withoutExistingLimit = (existing ?? '')
    .replace(/(?:^|\s)--max-old-space-size(?:=|\s+)\d+(?=\s|$)/gu, ' ')
    .trim();
  return [withoutExistingLimit, `--max-old-space-size=${memoryMb}`]
    .filter(Boolean)
    .join(' ');
}
