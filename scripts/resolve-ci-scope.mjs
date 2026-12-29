import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculateShardRange, COMPILER_INTEGRATION_EXCLUDES } from './run-implemented-tests.mjs';

export const CI_TEST_SHARD_COUNT = 12;

const ZERO_SHA_PATTERN = /^0+$/u;
const SHA_PATTERN = /^[0-9a-f]{40}$/iu;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const COMPILER_INTEGRATION_EXCLUDE_SET = new Set(COMPILER_INTEGRATION_EXCLUDES);
const PLAYWRIGHT_TEST_IMPORT_PATTERN = /(?:from\s+['"]@playwright\/test['"]|import\(\s*['"]@playwright\/test['"]\s*\))/u;

const GLOBAL_ROOT_FILES = new Set([
  'package.json',
  'bun.lock',
  'bunfig.toml',
  'biome.json',
  'biome.jsonc',
  'vitest.workspace-aliases.ts',
  '.github/workflows/ci.yml',
  'scripts/run-implemented-tests.mjs',
  'scripts/resolve-ci-scope.mjs',
  'scripts/publishable-packages.mjs',
  'scripts/build-publishable-packages.mjs',
  'scripts/publishable-package-compiler.mjs',
]);

const GLOBAL_PREFIXES = [
  'patches/',
  'security/',
  'test-support/',
  'examples/',
  'scripts/',
];

function isGlobalTriggerFile(file) {
  if (GLOBAL_ROOT_FILES.has(file)) return true;
  if (GLOBAL_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (/^tsconfig(?:\.[^/]+)?\.json$/u.test(file)) return true;
  if (/^vitest(?:\.[^/]+)?\.config\.[cm]?[jt]s$/u.test(file)) return true;
  return false;
}

function isRustFile(file) {
  return (
    file.endsWith('.rs')
    || file === 'Cargo.toml'
    || file === 'Cargo.lock'
    || file.endsWith('/Cargo.toml')
    || file.endsWith('/Cargo.lock')
    || file.startsWith('crates/')
  );
}

const PLAYWRIGHT_PACKAGES = new Set([
  'browser',
  'browser-process',
  'e2e',
  'react',
  'start-agentic',
  'testing',
]);

function isPlaywrightFile(file) {
  return (
    file.startsWith('docs-site/')
    || [...PLAYWRIGHT_PACKAGES].some((pkg) => file.startsWith(`packages/${pkg}/`))
    || /(?:^|\/)playwright[^/]*$/u.test(file)
    || file.includes('.spec.')
  );
}

function isPackageConsumerSmokeFile(file) {
  return (
    /(?:^|\/)package\.json$/u.test(file)
    || file === 'docs/v0.9-public-contract.json'
    || file.startsWith('packages/cli/')
    || file.startsWith('packages/create-archimancy/')
    || file.startsWith('packages/ai/')
  );
}

function isReleaseBumpCandidateFile(file) {
  return (
    file === 'RELEASE_NOTES.md'
    || file === 'package.json'
    || file === 'bun.lock'
    || file === 'docs-site/package.json'
    || file === 'docs-site/src/content/docs/about/built-on.mdx'
    || file === 'docs/v0.9-public-contract.json'
    || file === 'packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json'
    || file === 'scripts/check-release-readiness.mjs'
    || /^packages\/[a-z0-9][a-z0-9-]*\/package\.json$/u.test(file)
  );
}

function allowedVersionLinePatterns(file) {
  if (file === 'docs-site/src/content/docs/about/built-on.mdx') {
    return [
      {
        pattern: /^\| \[Biomancy\]\([^)]+\) \(`@archimancy\/biomancy`, [^)]+\) \| .+ \| (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) \| .+ \|$/u,
      },
    ];
  }
  if (file === 'scripts/check-release-readiness.mjs') {
    return [
      {
        pattern: /^const expectedVersion = process\.env\.ARCHIMANCY_RELEASE_VERSION \?\? '(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)';$/u,
      },
    ];
  }
  if (file === 'packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json') {
    return [
      {
        pattern: /^\s*"release":\s*"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
    ];
  }
  if (file === 'docs/v0.9-public-contract.json') {
    return [
      {
        pattern: /^\s*"(?:version|release)":\s*"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
      {
        pattern: /^\s*"@archimancy\/[a-z0-9-]+":\s*"(?:\^|~)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
    ];
  }
  if (file === 'bun.lock') {
    return [
      {
        pattern: /^\s*"(?:version|@archimancy\/[a-z0-9-]+)":\s*"(?:\^|~)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
    ];
  }
  if (
    file === 'package.json'
    || file === 'docs-site/package.json'
    || /^packages\/[a-z0-9][a-z0-9-]*\/package\.json$/u.test(file)
  ) {
    return [
      {
        pattern: /^\s*"version":\s*"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
      {
        pattern: /^\s*"@archimancy\/[a-z0-9-]+":\s*"(?:\^|~)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)",?\s*$/u,
      },
    ];
  }
  return [];
}

function matchVersionLine(file, line) {
  const patterns = allowedVersionLinePatterns(file);
  for (let i = 0; i < patterns.length; i += 1) {
    const match = patterns[i].pattern.exec(line);
    if (match && SEMVER_PATTERN.test(match[1])) {
      return { patternIndex: i, version: match[1] };
    }
  }
  return undefined;
}

/**
 * Fail-closed check for pure version-bump / `RELEASE_NOTES.md` commits.
 * Returns `true` ONLY when every changed file is in the explicit allowlist and
 * every changed line in non-`RELEASE_NOTES.md` files swaps the exact same
 * single semver `(fromVersion, toVersion)` pair with zero extra edits.
 */
export function isPureReleaseBumpDiff(changedFiles, diffText) {
  const normalizedFiles = [...new Set(
    changedFiles.map((file) => String(file).trim().replace(/\\/gu, '/')).filter(Boolean),
  )];
  if (normalizedFiles.length === 0) return false;
  if (!normalizedFiles.every((file) => isReleaseBumpCandidateFile(file))) return false;
  if (typeof diffText !== 'string' || diffText.trim().length === 0) return false;

  const sections = diffText.split(/^(?=diff --git )/mu).filter((chunk) => chunk.startsWith('diff --git '));
  if (sections.length === 0) return false;

  const allowedSet = new Set(normalizedFiles);
  const seenFiles = new Set();
  let expectedFromVersion;
  let expectedToVersion;

  for (const section of sections) {
    const lines = section.split('\n');
    const headerMatch = /^diff --git a\/(.+) b\/(.+)$/u.exec(lines[0] ?? '');
    if (!headerMatch) return false;
    const oldPath = headerMatch[1];
    const newPath = headerMatch[2];
    if (oldPath !== newPath || !allowedSet.has(newPath)) return false;
    seenFiles.add(newPath);

    if (newPath === 'RELEASE_NOTES.md') continue;

    let inHunk = false;
    let removed = [];
    let added = [];

    const verifyHunk = () => {
      if (removed.length !== added.length) return false;
      for (let i = 0; i < removed.length; i += 1) {
        const rem = removed[i];
        const add = added[i];
        if (rem === add) continue;
        const remMatch = matchVersionLine(newPath, rem);
        const addMatch = matchVersionLine(newPath, add);
        if (!remMatch || !addMatch || remMatch.patternIndex !== addMatch.patternIndex) return false;
        if (remMatch.version === addMatch.version) return false;
        if (rem.replace(remMatch.version, addMatch.version) !== add) return false;
        if (expectedFromVersion === undefined) {
          expectedFromVersion = remMatch.version;
          expectedToVersion = addMatch.version;
        } else if (expectedFromVersion !== remMatch.version || expectedToVersion !== addMatch.version) {
          return false;
        }
      }
      removed = [];
      added = [];
      return true;
    };

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (!inHunk) {
        if (
          line.startsWith('old mode ')
          || line.startsWith('new mode ')
          || line.startsWith('deleted file mode ')
          || line.startsWith('new file mode ')
          || line.startsWith('rename from ')
          || line.startsWith('rename to ')
          || line.startsWith('copy from ')
          || line.startsWith('copy to ')
          || line.startsWith('Binary files ')
        ) {
          return false;
        }
        if (line.startsWith('@@ ')) {
          inHunk = true;
        }
        continue;
      }
      if (line.startsWith('@@ ')) {
        if (!verifyHunk()) return false;
        continue;
      }
      if (line.startsWith('\\ No newline at end of file')) continue;
      if (line.startsWith('-')) {
        removed.push(line.slice(1));
      } else if (line.startsWith('+')) {
        added.push(line.slice(1));
      } else if (line.length > 0 && !line.startsWith(' ')) {
        return false;
      }
    }
    if (!inHunk || !verifyHunk()) return false;
  }

  for (const file of allowedSet) {
    if (!seenFiles.has(file)) return false;
  }
  return true;
}

/**
 * Computes which 1-based Vitest shards contain at least one sharded
 * `*.{proxy,vertical}.test.ts` file importing `@playwright/test`.
 * Returns a comma-wrapped string such as `,2,9,` (or `''` if none) so GitHub
 * Actions expressions can test exact shard membership with `contains(...)`.
 */
export function computePlaywrightShards(rootDir, totalShards = CI_TEST_SHARD_COUNT, affectedPackages = undefined) {
  const allowedDirs = affectedPackages && affectedPackages.length > 0
    ? new Set(affectedPackages)
    : undefined;
  const files = [];

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(?:proxy|vertical)\.test\.ts$/u.test(entry.name)) continue;
      const relPath = fullPath.slice(rootDir.length + 1).replace(/\\/gu, '/');
      if (relPath.startsWith('packages/internal-research/')) continue;
      if (COMPILER_INTEGRATION_EXCLUDE_SET.has(relPath)) continue;
      if (allowedDirs) {
        const match = /^packages\/([^/]+)\/test\//u.exec(relPath);
        if (!match || !allowedDirs.has(match[1])) continue;
      }
      files.push({ relPath, fullPath });
    }
  }

  walk(join(rootDir, 'packages'));
  if (files.length === 0) return '';

  // Mirrors Vitest BaseSequencer.shard sorting by sha1 of root-relative spec path.
  const ordered = files
    .map((entry) => ({
      ...entry,
      hash: createHash('sha1').update(`/${entry.relPath}`).digest('hex'),
    }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const playwrightIndices = new Set();
  for (let i = 0; i < ordered.length; i += 1) {
    const content = readFileSync(ordered[i].fullPath, 'utf8');
    if (PLAYWRIGHT_TEST_IMPORT_PATTERN.test(content)) {
      playwrightIndices.add(i);
    }
  }
  if (playwrightIndices.size === 0) return '';

  const matchingShards = [];
  for (let shard = 1; shard <= totalShards; shard += 1) {
    const [start, end] = calculateShardRange(ordered.length, shard, totalShards);
    for (let i = start; i < end; i += 1) {
      if (playwrightIndices.has(i)) {
        matchingShards.push(shard);
        break;
      }
    }
  }
  return matchingShards.length > 0 ? `,${matchingShards.join(',')},` : '';
}

/**
 * Loads the workspace dependency graph from `packages/<dir>/package.json`.
 * Returns `{ packages, reverseDependents, runtimeReverseDependents, devReverseDependents }`
 * keyed by package directory name.
 */
export function loadWorkspaceDependencyGraph(rootDir) {
  const packagesDir = join(rootDir, 'packages');
  const nameToDir = new Map();
  const manifests = new Map();
  const packages = new Set();

  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(packagesDir, entry.name, 'package.json');
    try {
      if (!statSync(manifestPath).isFile()) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      packages.add(entry.name);
      manifests.set(entry.name, manifest);
      if (typeof manifest.name === 'string') {
        nameToDir.set(manifest.name, entry.name);
      }
    } catch {
      // Skip non-package directories without a readable package.json.
    }
  }

  const reverseDependents = new Map();
  const runtimeReverseDependents = new Map();
  const devReverseDependents = new Map();
  for (const dir of packages) {
    reverseDependents.set(dir, new Set());
    runtimeReverseDependents.set(dir, new Set());
    devReverseDependents.set(dir, new Set());
  }

  for (const [dir, manifest] of manifests) {
    const peerMeta = manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === 'object'
      ? manifest.peerDependenciesMeta
      : undefined;
    for (const [sectionName, section] of [
      ['dependencies', manifest.dependencies],
      ['peerDependencies', manifest.peerDependencies],
      ['optionalDependencies', manifest.optionalDependencies],
    ]) {
      if (!section || typeof section !== 'object') continue;
      for (const depName of Object.keys(section)) {
        const depDir = nameToDir.get(depName);
        if (!depDir || depDir === dir) continue;
        // Optional peerDependencies are plugin/adapter hints, not mandatory runtime edges.
        // Record them as 1-hop reverse dependents so direct tests still run without forming SCC hubs.
        if (sectionName === 'peerDependencies' && peerMeta?.[depName]?.optional === true) {
          devReverseDependents.get(depDir)?.add(dir);
          reverseDependents.get(depDir)?.add(dir);
          continue;
        }
        runtimeReverseDependents.get(depDir)?.add(dir);
        reverseDependents.get(depDir)?.add(dir);
      }
    }

    if (manifest.devDependencies && typeof manifest.devDependencies === 'object') {
      for (const depName of Object.keys(manifest.devDependencies)) {
        const depDir = nameToDir.get(depName);
        if (!depDir || depDir === dir) continue;
        devReverseDependents.get(depDir)?.add(dir);
        reverseDependents.get(depDir)?.add(dir);
      }
    }
  }

  return {
    packages,
    reverseDependents,
    runtimeReverseDependents,
    devReverseDependents,
  };
}

/**
 * Resolves the deterministic CI execution scope for a given event and file list.
 */
export function resolveCiScope({
  eventName,
  changedFiles,
  dependencyGraph,
  isReleaseBumpOnly = false,
}) {
  const normalizedFiles = [...new Set(
    changedFiles.map((file) => String(file).trim().replace(/\\/gu, '/')).filter(Boolean),
  )];

  if (isReleaseBumpOnly && (eventName === 'pull_request' || eventName === 'push')) {
    return {
      full: false,
      releaseBumpOnly: true,
      affectedPackages: [],
      typecheckUnits: [],
      runCompilerSuites: false,
      runPackagesAndPerf: true,
      runPackageConsumerSmoke: true,
      runFullTypecheck: true,
      runRust: false,
      needPlaywright: false,
    };
  }

  const full = eventName !== 'pull_request'
    || normalizedFiles.some((file) => isGlobalTriggerFile(file));

  const runRust = full || normalizedFiles.some((file) => isRustFile(file));
  const directPlaywright = full || normalizedFiles.some((file) => isPlaywrightFile(file));

  if (full) {
    return {
      full: true,
      releaseBumpOnly: false,
      affectedPackages: [],
      typecheckUnits: [],
      runCompilerSuites: true,
      runPackagesAndPerf: true,
      runPackageConsumerSmoke: true,
      runFullTypecheck: true,
      runRust: true,
      needPlaywright: true,
    };
  }

  const directlyChanged = new Set();
  for (const file of normalizedFiles) {
    const match = /^packages\/([^/]+)\//u.exec(file);
    if (match && dependencyGraph.packages.has(match[1])) {
      directlyChanged.add(match[1]);
    }
  }

  // Walk runtime edges (`dependencies`, `peerDependencies`, `optionalDependencies`)
  // transitively, while traversing `devDependencies` only 1 hop so test/tooling
  // hubs cannot fan out into unrelated leaf packages.
  const runtimeEdges = dependencyGraph.runtimeReverseDependents ?? dependencyGraph.reverseDependents;
  const devEdges = dependencyGraph.devReverseDependents;

  const runtimeAffected = new Set();
  const queue = [...directlyChanged];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || runtimeAffected.has(current)) continue;
    runtimeAffected.add(current);
    for (const dependent of runtimeEdges.get(current) ?? []) {
      if (!runtimeAffected.has(dependent)) queue.push(dependent);
    }
  }

  const affected = new Set(runtimeAffected);
  if (devEdges) {
    for (const current of runtimeAffected) {
      for (const devDependent of devEdges.get(current) ?? []) {
        affected.add(devDependent);
      }
    }
  }

  // Always include `packages/dev` whenever any workspace package changes so
  // authoring skill public-surface checks (`skills.vertical.test.ts`) never drift.
  if (affected.size > 0 && dependencyGraph.packages.has('dev')) {
    affected.add('dev');
  }

  const affectedPackages = [...affected].sort();
  const typecheckUnits = affectedPackages.map((pkg) => `package:${pkg}`);
  const hasAffectedPackages = affectedPackages.length > 0;
  const runCompilerSuites = affected.has('compiler') || affected.has('vite');
  const runPackagesAndPerf = hasAffectedPackages;
  const runPackageConsumerSmoke = normalizedFiles.some((file) => isPackageConsumerSmokeFile(file));
  const runFullTypecheck = false;
  const needPlaywright =
    directPlaywright
    || affectedPackages.some((pkg) => PLAYWRIGHT_PACKAGES.has(pkg));

  return {
    full: false,
    releaseBumpOnly: false,
    affectedPackages,
    typecheckUnits,
    runCompilerSuites,
    runPackagesAndPerf,
    runPackageConsumerSmoke,
    runFullTypecheck,
    runRust,
    needPlaywright,
  };
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--event' && argv[i + 1]) {
      parsed.eventName = argv[++i];
    } else if (arg === '--base' && argv[i + 1]) {
      parsed.baseRef = argv[++i];
    } else if (arg === '--head' && argv[i + 1]) {
      parsed.headRef = argv[++i];
    } else if (arg === '--root' && argv[i + 1]) {
      parsed.rootDir = argv[++i];
    }
  }
  return parsed;
}

function readChangedFiles(rootDir, baseRef, headRef) {
  if (!baseRef || !headRef) {
    throw new Error('resolve-ci-scope requires both --base and --head on pull_request.');
  }
  const output = execFileSync(
    'git',
    ['diff', '--name-only', `${baseRef}...${headRef}`],
    { cwd: rootDir, encoding: 'utf8' },
  );
  return output.split('\n').map((line) => line.trim()).filter(Boolean);
}

function readDiffText(rootDir, diffArgs) {
  return execFileSync(
    'git',
    ['diff', '--unified=0', '--no-ext-diff', ...diffArgs],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = resolve(args.rootDir ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const eventName = args.eventName ?? process.env.GITHUB_EVENT_NAME ?? 'push';
  const baseRef = args.baseRef ?? process.env.ARCHIMANCY_CI_BASE;
  const headRef = args.headRef ?? process.env.ARCHIMANCY_CI_HEAD ?? 'HEAD';
  const beforeRef = process.env.ARCHIMANCY_CI_BEFORE;
  const afterRef = process.env.ARCHIMANCY_CI_AFTER ?? process.env.GITHUB_SHA ?? 'HEAD';
  const dependencyGraph = loadWorkspaceDependencyGraph(rootDir);

  let changedFiles = [];
  let isReleaseBumpOnly = false;
  if (eventName === 'pull_request') {
    changedFiles = readChangedFiles(rootDir, baseRef, headRef);
    if (changedFiles.length > 0 && changedFiles.every((file) => isReleaseBumpCandidateFile(file))) {
      try {
        const diffText = readDiffText(rootDir, [`${baseRef}...${headRef}`]);
        isReleaseBumpOnly = isPureReleaseBumpDiff(changedFiles, diffText);
      } catch {
        // Fail closed to normal scoping if diff inspection fails.
        isReleaseBumpOnly = false;
      }
    }
  } else if (
    eventName === 'push'
    && beforeRef
    && SHA_PATTERN.test(beforeRef)
    && !ZERO_SHA_PATTERN.test(beforeRef)
    && afterRef
    && SHA_PATTERN.test(afterRef)
  ) {
    try {
      const output = execFileSync(
        'git',
        ['diff', '--name-only', beforeRef, afterRef],
        { cwd: rootDir, encoding: 'utf8' },
      );
      changedFiles = output.split('\n').map((line) => line.trim()).filter(Boolean);
      if (changedFiles.length > 0 && changedFiles.every((file) => isReleaseBumpCandidateFile(file))) {
        const diffText = readDiffText(rootDir, [beforeRef, afterRef]);
        isReleaseBumpOnly = isPureReleaseBumpDiff(changedFiles, diffText);
      }
    } catch {
      // Fail closed to full CI on push if git diff fails.
      changedFiles = [];
      isReleaseBumpOnly = false;
    }
  }

  const scope = resolveCiScope({ eventName, changedFiles, dependencyGraph, isReleaseBumpOnly });
  const playwrightShards = scope.full
    ? computePlaywrightShards(rootDir, CI_TEST_SHARD_COUNT)
    : scope.affectedPackages.length > 0 && scope.needPlaywright
      ? computePlaywrightShards(rootDir, CI_TEST_SHARD_COUNT, scope.affectedPackages)
      : '';
  const outputs = {
    full: String(scope.full),
    release_bump_only: String(scope.releaseBumpOnly),
    affected_packages: scope.affectedPackages.join(','),
    typecheck_units: scope.typecheckUnits.join(','),
    run_compiler_suites: String(scope.runCompilerSuites),
    run_packages_and_perf: String(scope.runPackagesAndPerf),
    run_package_consumer_smoke: String(scope.runPackageConsumerSmoke),
    run_full_typecheck: String(scope.runFullTypecheck),
    run_rust: String(scope.runRust),
    need_playwright: String(scope.needPlaywright),
    playwright_shards: playwrightShards,
  };

  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join('');
    appendFileSync(process.env.GITHUB_OUTPUT, lines, 'utf8');
  }

  process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`);
}
