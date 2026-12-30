import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTypecheckResultCache, defaultTypecheckCacheDirectory, listedTypeScriptFiles } from './typecheck-result-cache.mjs';
import { collectTypeScriptFiles, partition } from './typecheck-selection.mjs';
import { typecheckUnitConfig } from './typecheck-unit-config.mjs';

export function parseTypecheckShardConfig(env = process.env) {
  const rawShard = env.ARCHIMANCY_TYPECHECK_SHARD?.trim();
  const rawShards = env.ARCHIMANCY_TYPECHECK_SHARDS?.trim();
  if (!rawShard && !rawShards) return undefined;
  if (!rawShard || !rawShards) {
    throw new Error('ARCHIMANCY_TYPECHECK_SHARD and ARCHIMANCY_TYPECHECK_SHARDS must both be set.');
  }
  const shards = Number(rawShards);
  if (!Number.isSafeInteger(shards) || shards < 1 || shards > 32) {
    throw new Error('ARCHIMANCY_TYPECHECK_SHARDS must be an integer between 1 and 32.');
  }
  const shard = Number(rawShard);
  if (!Number.isSafeInteger(shard) || shard < 1 || shard > shards) {
    throw new Error(`ARCHIMANCY_TYPECHECK_SHARD must be an integer between 1 and ${shards}.`);
  }
  return { shard, shards };
}

export function selectTypecheckShardUnits(units, shardConfig) {
  if (!shardConfig) return units;
  return units.filter((_, index) => index % shardConfig.shards === shardConfig.shard - 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await runMain();
}

async function runMain() {
const root = resolve(process.cwd());
const packageRoot = join(root, 'packages');
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const temporaryRoot = await mkdtemp(join(tmpdir(), 'archimancy-typecheck-'));
const configuredWorkers = Number.parseInt(
  process.env.ARCHIMANCY_TYPECHECK_WORKERS ?? '',
  10,
);
const workers =
  Number.isSafeInteger(configuredWorkers) && configuredWorkers > 0
    ? configuredWorkers
    : Math.min(2, availableParallelism());
const maximumHeapMegabytes = 6_144;
const unitFilter = process.env.ARCHIMANCY_TYPECHECK_FILTER?.trim();
// Exact unit names, comma separated (see typecheck-changed.mjs); takes precedence over the substring filter.
const unitNames = process.env.ARCHIMANCY_TYPECHECK_UNITS?.split(',').map((name) => name.trim()).filter(Boolean);
const shardConfig = parseTypecheckShardConfig(process.env);
const cacheDirectory = defaultTypecheckCacheDirectory();
const cache = cacheDirectory ? createTypecheckResultCache({ root, directory: cacheDirectory }) : undefined;
const sharedKeyInputs = cache && {
  typescript: JSON.parse(readFileSync(join(root, 'node_modules/typescript/package.json'), 'utf8')).version,
  node: process.versions.node,
  rootConfig: digestOf(join(root, 'tsconfig.json')),
  lock: digestOf(join(root, 'bun.lock')),
};
let cachedUnits = 0;

try {
  const packages = (await readdir(packageRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const scriptFiles = collectTypeScriptFiles(join(root, 'scripts'));
  const scriptShards = partition(scriptFiles, 4);
  const allUnits = [
    ...packages.map((name) => ({
      name: `package:${name}`,
      include: [
        join(root, 'packages', name, '**/*.ts'),
        join(root, 'packages', name, '**/*.tsx'),
      ],
    })),
    ...scriptShards.map((files, index) => ({
      name: `scripts:${index + 1}`,
      files,
    })),
    {
      name: 'workspace-config',
      files: [
        join(root, 'vitest.config.ts'),
        join(root, 'vitest.character.config.ts'),
        join(root, 'vitest.e2e.config.ts'),
      ],
    },
  ];
  const matchedUnits = unitNames
    ? allUnits.filter((unit) => unitNames.includes(unit.name))
    : unitFilter
      ? allUnits.filter((unit) => unit.name.includes(unitFilter))
      : allUnits;
  if (unitNames && matchedUnits.length !== unitNames.length) {
    throw new Error(`ARCHIMANCY_TYPECHECK_UNITS names unknown units: ${unitNames.filter((name) => !allUnits.some((unit) => unit.name === name)).join(', ')}.`);
  }
  if (matchedUnits.length === 0) {
    throw new Error(
      `ARCHIMANCY_TYPECHECK_FILTER=${JSON.stringify(unitFilter)} matched no units.`,
    );
  }
  const units = selectTypecheckShardUnits(matchedUnits, shardConfig);

  const failures = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, units.length) }, async () => {
      while (cursor < units.length) {
        const index = cursor++;
        const unit = units[index];
        if (!unit) continue;
        const configPath = join(
          temporaryRoot,
          `${String(index).padStart(3, '0')}.json`,
        );
        const config = typecheckUnitConfig(root, temporaryRoot, unit);
        const key = cache?.key({ ...sharedKeyInputs, unit: unit.name,
          roots: (unit.files ?? unit.include).map((path) => relative(root, path)) });
        if (key && cache.hit(key)) {
          cachedUnits += 1;
          console.log(`[typecheck] ${unit.name} (unchanged, cached)`);
          continue;
        }
        await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
        const result = await runTypeScript(configPath, key !== undefined, {
          root,
          tsc,
          maximumHeapMegabytes,
        });
        if (result.code === 0 && key) cache.record(key, listedTypeScriptFiles(result.stdout));
        if (result.code !== 0) {
          const failure = {
            name: unit.name,
            output: `${result.stdout}${result.stderr}`,
          };
          failures.push(failure);
          console.error(
            `[typecheck] ${unit.name} failed\n${failure.output.trim()}`,
          );
        } else {
          console.log(
            `[typecheck] ${unit.name} (${result.durationMilliseconds}ms)`,
          );
        }
      }
    }),
  );

  if (failures.length > 0) {
    throw new Error(
      `Workspace typecheck failed in ${failures.length} unit(s):\n${failures
        .map(
          ({ name, output }) =>
            `\n--- ${name} ---\n${output.trim() || 'TypeScript exited without diagnostics.'}`,
        )
        .join('\n')}`,
    );
  }
  console.log(
    shardConfig
      ? `Workspace typecheck shard ${shardConfig.shard}/${shardConfig.shards} passed for ${units.length} of ${matchedUnits.length} unit(s).`
      : unitNames
        ? `Workspace typecheck passed for ${units.length} selected unit(s).`
        : unitFilter
          ? `Workspace typecheck passed for ${units.length} unit(s) matching ${JSON.stringify(unitFilter)}.`
          : `Workspace typecheck passed for ${packages.length} packages, ` +
              `${scriptShards.length} script shards, and the root TypeScript configs.`,
  );
  if (cache) {
    console.log(`[typecheck] ${cachedUnits} of ${units.length} unit(s) unchanged since a passing run (cache ${cacheDirectory}; ARCHIMANCY_TYPECHECK_CACHE=off disables).`);
    cache.prune();
  }
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
}

function digestOf(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function runTypeScript(configPath, listFiles, { root, tsc, maximumHeapMegabytes }) {
  return new Promise((resolveResult) => {
    const startedAt = Date.now();
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${maximumHeapMegabytes}`,
        tsc,
        '--project',
        configPath,
        '--pretty',
        'false',
        ...(listFiles ? ['--listFiles'] : []),
      ],
      {
        cwd: root,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code, signal) => {
      resolveResult({
        code: code ?? (signal ? 1 : 0),
        stdout,
        durationMilliseconds: Date.now() - startedAt,
        stderr: signal
          ? `${stderr}\nTypeScript terminated by signal ${signal}.`
          : stderr,
      });
    });
  });
}
