import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPILER_INTEGRATION_EXCLUDES = Object.freeze([
  'packages/compiler/test/application-workflows.vertical.test.ts',
  'packages/compiler/test/compiler-artifacts.vertical.test.ts',
  'packages/compiler/test/application-reactive.vertical.test.ts',
  'packages/compiler/test/selected-assembly-native-model.vertical.test.ts',
  'packages/compiler/test/application-http-query-profile.vertical.test.ts',
  'packages/compiler/test/application-http.vertical.test.ts',
  'packages/vite/test/vite.vertical.test.ts',
]);

export const COMPILER_INTEGRATION_SCRIPTS = Object.freeze([
  'scripts/run-compiler-artifact-tests.mjs',
  'scripts/run-workflow-compiler-tests.mjs',
  'scripts/run-http-compiler-tests.mjs',
  'scripts/run-reactive-compiler-tests.mjs',
  'scripts/run-vite-integration-tests.mjs',
  'scripts/run-http-query-profile-tests.mjs',
]);

export function parseCompilerSuiteGroupConfig(env = process.env) {
  const rawGroup = env.ARCHIMANCY_COMPILER_SUITE_GROUP?.trim();
  const rawGroups = env.ARCHIMANCY_COMPILER_SUITE_GROUPS?.trim();
  if (!rawGroup && !rawGroups) return undefined;
  if (!rawGroup) {
    throw new Error('ARCHIMANCY_COMPILER_SUITE_GROUP must be set when ARCHIMANCY_COMPILER_SUITE_GROUPS is specified.');
  }
  const groups = rawGroups ? Number(rawGroups) : 2;
  if (!Number.isSafeInteger(groups) || groups < 1 || groups > COMPILER_INTEGRATION_SCRIPTS.length) {
    throw new Error(`ARCHIMANCY_COMPILER_SUITE_GROUPS must be an integer between 1 and ${COMPILER_INTEGRATION_SCRIPTS.length}.`);
  }
  const group = Number(rawGroup);
  if (!Number.isSafeInteger(group) || group < 1 || group > groups) {
    throw new Error(`ARCHIMANCY_COMPILER_SUITE_GROUP must be an integer between 1 and ${groups}.`);
  }
  return { group, groups };
}

export function selectCompilerSuiteScripts(groupConfig) {
  if (!groupConfig) return [...COMPILER_INTEGRATION_SCRIPTS];
  return COMPILER_INTEGRATION_SCRIPTS.filter(
    (_, index) => index % groupConfig.groups === groupConfig.group - 1,
  );
}

export function parseShardConfig(env = process.env) {
  const shards = boundedInteger(env.ARCHIMANCY_TEST_SHARDS, 32, 'ARCHIMANCY_TEST_SHARDS');
  const workers = boundedInteger(env.ARCHIMANCY_TEST_MAX_WORKERS, 1, 'ARCHIMANCY_TEST_MAX_WORKERS');
  const startShard = boundedInteger(env.ARCHIMANCY_TEST_START_SHARD, 1, 'ARCHIMANCY_TEST_START_SHARD');
  const endShard = boundedInteger(env.ARCHIMANCY_TEST_END_SHARD, shards, 'ARCHIMANCY_TEST_END_SHARD');
  if (startShard > endShard) {
    throw new Error('ARCHIMANCY_TEST_START_SHARD cannot exceed ARCHIMANCY_TEST_END_SHARD.');
  }
  if (endShard > shards) {
    throw new Error('ARCHIMANCY_TEST_END_SHARD cannot exceed ARCHIMANCY_TEST_SHARDS.');
  }
  const skipCompilerSuites = env.ARCHIMANCY_TEST_SKIP_COMPILER_SUITES === '1';
  const onlyCompilerSuites = env.ARCHIMANCY_TEST_ONLY_COMPILER_SUITES === '1';
  if (skipCompilerSuites && onlyCompilerSuites) {
    throw new Error('ARCHIMANCY_TEST_SKIP_COMPILER_SUITES and ARCHIMANCY_TEST_ONLY_COMPILER_SUITES cannot both be set.');
  }
  const maxOldSpaceSizeMb = boundedMemoryMb(
    env.ARCHIMANCY_TEST_MAX_OLD_SPACE_MB,
    workers > 1 ? 5_120 : 8_192,
    'ARCHIMANCY_TEST_MAX_OLD_SPACE_MB',
  );
  return {
    shards,
    workers,
    startShard,
    endShard,
    skipCompilerSuites,
    onlyCompilerSuites,
    maxOldSpaceSizeMb,
    continueOnError: env.ARCHIMANCY_TEST_CONTINUE_ON_ERROR === '1',
    rawAffectedPackages: env.ARCHIMANCY_TEST_AFFECTED_PACKAGES?.trim(),
  };
}

export function resolveAffectedPackageTargets(rawAffectedPackages, existsFn = (relPath) => existsSync(resolve(relPath))) {
  if (!rawAffectedPackages || rawAffectedPackages === '*') return undefined;
  if (rawAffectedPackages === '__none__') return [];
  const dirs = [...new Set(rawAffectedPackages.split(',').map((entry) => entry.trim()).filter(Boolean))];
  return dirs
    .filter((dir) => /^[a-z0-9][a-z0-9-]*$/u.test(dir))
    .map((dir) => `packages/${dir}/test`)
    .filter((relPath) => existsFn(relPath));
}

/**
 * Mirrors Vitest's `BaseSequencer.calculateShardRange(filesCount, index, count)`
 * (`[startInclusive, endExclusive)`) so shard partition coverage is testable directly.
 */
export function calculateShardRange(filesCount, index, count) {
  if (!Number.isSafeInteger(filesCount) || filesCount < 0) {
    throw new Error('filesCount must be a non-negative integer.');
  }
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error('count must be a positive integer.');
  }
  if (!Number.isSafeInteger(index) || index < 1 || index > count) {
    throw new Error(`index must be an integer between 1 and ${count}.`);
  }
  const baseShardSize = Math.floor(filesCount / count);
  const remainderTestFilesCount = filesCount % count;
  if (remainderTestFilesCount >= index) {
    const shardSize = baseShardSize + 1;
    return [shardSize * (index - 1), shardSize * index];
  }
  const shardStart =
    remainderTestFilesCount * (baseShardSize + 1)
    + (index - remainderTestFilesCount - 1) * baseShardSize;
  return [shardStart, shardStart + baseShardSize];
}

// Compiler integration files deliberately exercise full ComponentizeJS and TypeKro pipelines. Keep
// each release-gate process small and sequential so those suites cannot accumulate near Node's heap
// ceiling merely because they happened to hash into the same concurrent shard.
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const {
    shards,
    workers,
    startShard,
    endShard,
    skipCompilerSuites,
    onlyCompilerSuites,
    maxOldSpaceSizeMb,
    continueOnError,
    rawAffectedPackages,
  } = parseShardConfig(process.env);
  const vitest = resolve('node_modules/vitest/vitest.mjs');
  const affectedPackageTargets = resolveAffectedPackageTargets(rawAffectedPackages);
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
          ...COMPILER_INTEGRATION_EXCLUDES.map((file) => `--exclude=${file}`),
          '--passWithNoTests',
          ...(affectedPackageTargets ?? []),
        ], maxOldSpaceSizeMb);
        if (code !== 0) {
          if (!continueOnError) process.exit(code);
          failedRuns.push(`shard ${shard}/${shards} (exit ${code})`);
        }
      }
    }
  }

  if (!skipCompilerSuites) {
    const compilerGroup = parseCompilerSuiteGroupConfig(process.env);
    const compilerScripts = selectCompilerSuiteScripts(compilerGroup);
    if (compilerGroup) {
      process.stdout.write(
        `\nCompiler integration suite group ${compilerGroup.group}/${compilerGroup.groups} (${compilerScripts.length} scripts)\n`,
      );
    }
    for (const script of compilerScripts) {
      const code = await run(process.execPath, [resolve(script)], maxOldSpaceSizeMb);
      if (code !== 0) {
        if (!continueOnError) process.exit(code);
        failedRuns.push(`${script} (exit ${code})`);
      }
    }
  }
  if (failedRuns.length > 0) {
    console.error(`\nFailed implemented test runs:\n${failedRuns.map((entry) => `- ${entry}`).join('\n')}`);
    process.exit(1);
  }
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

function run(command, args, maxOldSpaceSizeMb) {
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
