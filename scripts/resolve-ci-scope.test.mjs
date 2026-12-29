import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_TEST_SHARD_COUNT,
  computePlaywrightShards,
  isPureReleaseBumpDiff,
  loadWorkspaceDependencyGraph,
  resolveCiScope,
} from './resolve-ci-scope.mjs';

function makeGraph() {
  const packages = new Set(['core', 'compiler', 'deployment-contract', 'deployment-compiler', 'deployment-typekro', 'dev', 'leaf-pkg']);
  const reverseDependents = new Map([
    ['core', new Set(['compiler', 'deployment-contract'])],
    ['compiler', new Set()],
    ['deployment-contract', new Set(['deployment-compiler', 'deployment-typekro'])],
    ['deployment-compiler', new Set()],
    ['deployment-typekro', new Set()],
    ['dev', new Set()],
    ['leaf-pkg', new Set()],
  ]);
  return { packages, reverseDependents };
}

test('changed leaf package selects only leaf and dev without compiler, rust, or playwright', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/leaf-pkg/src/index.ts'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: ['dev', 'leaf-pkg'],
    typecheckUnits: ['package:dev', 'package:leaf-pkg'],
    runCompilerSuites: false,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  });
});

test('changed package expands transitively to reverse dependents and dev', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/deployment-contract/src/index.ts'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: ['deployment-compiler', 'deployment-contract', 'deployment-typekro', 'dev'],
    typecheckUnits: ['package:deployment-compiler', 'package:deployment-contract', 'package:deployment-typekro', 'package:dev'],
    runCompilerSuites: false,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  });
});

test('devDependencies reverse edges traverse only one hop and do not fan out through hubs', () => {
  const graph = {
    packages: new Set(['lib', 'hub', 'unrelated-leaf', 'runtime-app', 'dev']),
    reverseDependents: new Map([
      ['lib', new Set(['hub', 'runtime-app'])],
      ['hub', new Set(['unrelated-leaf'])],
      ['runtime-app', new Set()],
      ['unrelated-leaf', new Set()],
      ['dev', new Set()],
    ]),
    runtimeReverseDependents: new Map([
      ['lib', new Set(['runtime-app'])],
      ['hub', new Set(['unrelated-leaf'])],
      ['runtime-app', new Set()],
      ['unrelated-leaf', new Set()],
      ['dev', new Set()],
    ]),
    devReverseDependents: new Map([
      ['lib', new Set(['hub'])],
      ['hub', new Set()],
      ['runtime-app', new Set()],
      ['unrelated-leaf', new Set()],
      ['dev', new Set()],
    ]),
  };

  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/lib/src/index.ts'],
    dependencyGraph: graph,
  });
  assert.deepEqual(scope, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: ['dev', 'hub', 'lib', 'runtime-app'],
    typecheckUnits: ['package:dev', 'package:hub', 'package:lib', 'package:runtime-app'],
    runCompilerSuites: false,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  });
  assert.equal(scope.affectedPackages.includes('unrelated-leaf'), false);
});

test('changing core pulls in compiler and enables compiler suites', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/core/src/graph.ts'],
    dependencyGraph: makeGraph(),
  });
  assert.equal(scope.full, false);
  assert.equal(scope.runCompilerSuites, true);
  assert.equal(scope.runPackagesAndPerf, true);
  assert.equal(scope.runPackageConsumerSmoke, false);
  assert.equal(scope.runFullTypecheck, false);
  assert.ok(scope.affectedPackages.includes('compiler'));
  assert.ok(scope.affectedPackages.includes('deployment-compiler'));
  assert.ok(scope.affectedPackages.includes('dev'));
});

test('changed root package.json forces full CI scope', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['package.json', 'packages/leaf-pkg/src/index.ts'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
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
  });
});

test('non-pull_request event forces full CI scope', () => {
  const scope = resolveCiScope({
    eventName: 'push',
    changedFiles: ['README.md'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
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
  });
});

test('changed Rust file enables runRust without forcing full JS suite or packages/perf', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['crates/archimancy-operator-host/src/main.rs'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: false,
    runPackagesAndPerf: false,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: true,
    needPlaywright: false,
  });
});

test('docs-only change skips heavy build/perf/typecheck jobs and enables playwright only for docs-site', () => {
  const readmeOnly = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['README.md'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(readmeOnly, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: false,
    runPackagesAndPerf: false,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  });

  const docsSite = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['docs-site/src/content/docs/index.mdx'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(docsSite, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: false,
    runPackagesAndPerf: false,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: true,
  });

  const docsDiagramsScript = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['docs-site/scripts/check-diagrams.mjs'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(docsDiagramsScript, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: false,
    runPackagesAndPerf: false,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: true,
  });
});

test('workspace graph resolves deployment-typekro, dev-only edge, and Playwright packages accurately', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workspaceGraph = loadWorkspaceDependencyGraph(repoRoot);

  const deploymentTypekroOnly = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/deployment-typekro/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(deploymentTypekroOnly.full, false);
  assert.ok(deploymentTypekroOnly.affectedPackages.length <= 20);
  assert.ok(deploymentTypekroOnly.affectedPackages.includes('deployment-typekro'));
  assert.ok(deploymentTypekroOnly.affectedPackages.includes('vite'));
  assert.equal(deploymentTypekroOnly.affectedPackages.includes('runtime-rivet'), false);
  assert.equal(deploymentTypekroOnly.affectedPackages.includes('runtime-postgres'), false);
  assert.equal(deploymentTypekroOnly.runCompilerSuites, true);
  assert.equal(deploymentTypekroOnly.runPackagesAndPerf, true);
  assert.equal(deploymentTypekroOnly.runPackageConsumerSmoke, false);
  assert.equal(deploymentTypekroOnly.runFullTypecheck, false);
  assert.equal(deploymentTypekroOnly.needPlaywright, false);

  const cliOnly = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/cli/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.deepEqual(cliOnly, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: ['cli', 'dev'],
    typecheckUnits: ['package:cli', 'package:dev'],
    runCompilerSuites: false,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: true,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  });

  const deploymentCompiler = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/deployment-compiler/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(deploymentCompiler.full, false);
  assert.ok(deploymentCompiler.affectedPackages.length <= 20);
  assert.ok(deploymentCompiler.affectedPackages.includes('deployment-compiler'));
  assert.equal(deploymentCompiler.affectedPackages.includes('testing'), false);
  assert.equal(deploymentCompiler.affectedPackages.includes('runtime-rivet'), false);
  assert.equal(deploymentCompiler.affectedPackages.includes('runtime-postgres'), false);
  assert.equal(deploymentCompiler.runCompilerSuites, true);
  assert.equal(deploymentCompiler.runPackageConsumerSmoke, false);
  assert.equal(deploymentCompiler.needPlaywright, false);

  const devicesScope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/devices/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(devicesScope.full, false);
  assert.ok(devicesScope.affectedPackages.includes('runtime-satellite'));
  assert.equal(devicesScope.runCompilerSuites, false);

  const directReact = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/react/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(directReact.full, false);
  assert.equal(directReact.runCompilerSuites, false);
  assert.equal(directReact.needPlaywright, true);

  const directTesting = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/testing/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(directTesting.full, false);
  assert.equal(directTesting.needPlaywright, true);

  const transitivePlaywright = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/upstream/src/index.ts'],
    dependencyGraph: {
      packages: new Set(['upstream', 'testing', 'dev']),
      reverseDependents: new Map([
        ['upstream', new Set(['testing'])],
        ['testing', new Set()],
        ['dev', new Set()],
      ]),
    },
  });
  assert.deepEqual(transitivePlaywright, {
    full: false,
    releaseBumpOnly: false,
    affectedPackages: ['dev', 'testing', 'upstream'],
    typecheckUnits: ['package:dev', 'package:testing', 'package:upstream'],
    runCompilerSuites: false,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: true,
  });
});

test('shared test infrastructure and scripts trigger full CI scope', () => {
  for (const file of [
    'vitest.workspace-aliases.ts',
    'test-support/foo.ts',
    'examples/foo/index.ts',
    'scripts/check-something.mjs',
  ]) {
    const scope = resolveCiScope({
      eventName: 'pull_request',
      changedFiles: [file],
      dependencyGraph: makeGraph(),
    });
    assert.equal(scope.full, true, `expected full: true for ${file}`);
    assert.equal(scope.runCompilerSuites, true, `expected runCompilerSuites: true for ${file}`);
    assert.equal(scope.runPackagesAndPerf, true, `expected runPackagesAndPerf: true for ${file}`);
    assert.equal(scope.runFullTypecheck, true, `expected runFullTypecheck: true for ${file}`);
    assert.equal(scope.runRust, true, `expected runRust: true for ${file}`);
    assert.equal(scope.needPlaywright, true, `expected needPlaywright: true for ${file}`);
  }
});

test('ci.yml contains no falsy-value ternaries and wires shared builds, cached Playwright, 12 shards, and release-bump fast-path', () => {
  const ciPath = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'ci.yml');
  const ciYaml = readFileSync(ciPath, 'utf8');
  assert.doesNotMatch(ciYaml, /&&\s*(?:0|''|""|false)\s*\|\|/u);
  assert.match(ciYaml, /cancel-in-progress:\s*true/u);
  assert.match(ciYaml, /fetch-depth:\s*0/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_BEFORE:\s*\$\{\{ github\.event\.before \}\}/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_AFFECTED_PACKAGES:.*&& '\*' \|\|/u);
  assert.match(ciYaml, /name:\s*Tests \(shard \$\{\{ matrix\.shard \}\}\/12\)/u);
  assert.match(ciYaml, /shard:\s*\[1,\s*2,\s*3,\s*4,\s*5,\s*6,\s*7,\s*8,\s*9,\s*10,\s*11,\s*12\]/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_SHARDS:\s*'12'/u);
  assert.match(ciYaml, /key:\s*workspace-dist-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}/u);
  assert.match(ciYaml, /key:\s*playwright-chromium-\$\{\{ runner\.os \}\}-\$\{\{ steps\.playwright-version\.outputs\.version \}\}/u);
  assert.match(ciYaml, /needs:\s*\[scope,\s*build\]/u);
  assert.match(ciYaml, /contains\(needs\.scope\.outputs\.playwright_shards,\s*format\(',\{0\},',\s*matrix\.shard\)\)/u);
  assert.doesNotMatch(ciYaml, /bun run test:implemented/u);
  assert.match(
    ciYaml,
    /- name: Install Playwright Chromium for diagram checks\n\s+if: needs\.scope\.outputs\.need_playwright == 'true'/u,
  );
  assert.match(
    ciYaml,
    /- name: Release-bump typecheck, lint, and contract checks\n\s+if: needs\.scope\.outputs\.full != 'true' && needs\.scope\.outputs\.release_bump_only == 'true'[\s\S]*?bun run check:v09:public-contracts[\s\S]*?bun run check:authoring-skill-surface[\s\S]*?bun run check:release/u,
  );
  assert.match(
    ciYaml,
    /- name: Scoped typecheck, lint, and fast contract checks\n\s+if: needs\.scope\.outputs\.full != 'true' && needs\.scope\.outputs\.release_bump_only != 'true' && needs\.scope\.outputs\.typecheck_units != ''[\s\S]*?bun run check:module-boundaries/u,
  );
  assert.match(
    ciYaml,
    /- name: Check docs Mermaid diagrams\n\s+if: needs\.scope\.outputs\.full != 'true' && needs\.scope\.outputs\.release_bump_only != 'true' && needs\.scope\.outputs\.need_playwright == 'true'\n\s+run: bun run check:docs-diagrams/u,
  );
  assert.match(
    ciYaml,
    /- name: Run fast v0\.9 foundation, scorecard, catalog, and evidence checks\n\s+if: needs\.scope\.outputs\.run_packages_and_perf == 'true'/u,
  );
  assert.match(
    ciYaml,
    /- name: Run performance benchmarks and tarball consumer smoke\n\s+if: needs\.scope\.outputs\.run_packages_and_perf == 'true' && needs\.scope\.outputs\.run_package_consumer_smoke == 'true'/u,
  );
  assert.match(
    ciYaml,
    /- name: Run Rust checks\n\s+if: needs\.scope\.outputs\.run_rust == 'true'/u,
  );
});

test('isPureReleaseBumpDiff accepts pure version bumps and RELEASE_NOTES.md and fails closed on any non-version edit', () => {
  const cleanBumpDiff = [
    'diff --git a/RELEASE_NOTES.md b/RELEASE_NOTES.md',
    'index 1111111..2222222 100644',
    '--- a/RELEASE_NOTES.md',
    '+++ b/RELEASE_NOTES.md',
    '@@ -1,0 +1,2 @@',
    '+## v0.1.14',
    '+- Fix something.',
    'diff --git a/packages/core/package.json b/packages/core/package.json',
    'index 1111111..2222222 100644',
    '--- a/packages/core/package.json',
    '+++ b/packages/core/package.json',
    '@@ -3 +3 @@',
    '-  "version": "0.1.13",',
    '+  "version": "0.1.14",',
    'diff --git a/packages/cli/package.json b/packages/cli/package.json',
    'index 1111111..2222222 100644',
    '--- a/packages/cli/package.json',
    '+++ b/packages/cli/package.json',
    '@@ -3 +3 @@',
    '-  "version": "0.1.13",',
    '+  "version": "0.1.14",',
    '@@ -20,2 +20,2 @@',
    '-    "dependencies": {',
    '-    "@archimancy/core": "0.1.13",',
    '+    "dependencies": {',
    '+    "@archimancy/core": "0.1.14",',
    'diff --git a/docs/v0.9-public-contract.json b/docs/v0.9-public-contract.json',
    'index 1111111..2222222 100644',
    '--- a/docs/v0.9-public-contract.json',
    '+++ b/docs/v0.9-public-contract.json',
    '@@ -22 +22 @@',
    '-      "version": "0.1.13",',
    '+      "version": "0.1.14",',
    'diff --git a/packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json b/packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json',
    'index 1111111..2222222 100644',
    '--- a/packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json',
    '+++ b/packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json',
    '@@ -3 +3 @@',
    '-  "release": "0.1.13",',
    '+  "release": "0.1.14",',
    'diff --git a/docs-site/src/content/docs/about/built-on.mdx b/docs-site/src/content/docs/about/built-on.mdx',
    'index 1111111..2222222 100644',
    '--- a/docs-site/src/content/docs/about/built-on.mdx',
    '+++ b/docs-site/src/content/docs/about/built-on.mdx',
    '@@ -154 +154 @@',
    '-| [Biomancy](/learn/develop/biomancy/) (`@archimancy/biomancy`, beta) | Replacing changed code in a running Local process | 0.1.13 | Apache-2.0 |',
    '+| [Biomancy](/learn/develop/biomancy/) (`@archimancy/biomancy`, beta) | Replacing changed code in a running Local process | 0.1.14 | Apache-2.0 |',
    'diff --git a/scripts/check-release-readiness.mjs b/scripts/check-release-readiness.mjs',
    'index 1111111..2222222 100644',
    '--- a/scripts/check-release-readiness.mjs',
    '+++ b/scripts/check-release-readiness.mjs',
    '@@ -15 +15 @@',
    "-const expectedVersion = process.env.ARCHIMANCY_RELEASE_VERSION ?? '0.1.13';",
    "+const expectedVersion = process.env.ARCHIMANCY_RELEASE_VERSION ?? '0.1.14';",
  ].join('\n');
  const cleanFiles = [
    'RELEASE_NOTES.md',
    'packages/core/package.json',
    'packages/cli/package.json',
    'docs/v0.9-public-contract.json',
    'packages/dev/skills/archimancy-authoring-review/references/public-surface-map.json',
    'docs-site/src/content/docs/about/built-on.mdx',
    'scripts/check-release-readiness.mjs',
  ];
  assert.equal(isPureReleaseBumpDiff(cleanFiles, cleanBumpDiff), true);

  // RELEASE_NOTES.md only.
  assert.equal(
    isPureReleaseBumpDiff(
      ['RELEASE_NOTES.md'],
      'diff --git a/RELEASE_NOTES.md b/RELEASE_NOTES.md\n@@ -1,0 +1 @@\n+## Notes\n',
    ),
    true,
  );

  // Extra dependency line in package.json must fail closed.
  assert.equal(
    isPureReleaseBumpDiff(
      ['packages/core/package.json'],
      [
        'diff --git a/packages/core/package.json b/packages/core/package.json',
        '@@ -3 +3,2 @@',
        '-  "version": "0.1.13",',
        '+  "version": "0.1.14",',
        '+  "zod": "3.24.0",',
      ].join('\n'),
    ),
    false,
  );

  // Any third-party dependency version bump must fail closed.
  assert.equal(
    isPureReleaseBumpDiff(
      ['packages/core/package.json'],
      [
        'diff --git a/packages/core/package.json b/packages/core/package.json',
        '@@ -10 +10 @@',
        '-  "zod": "0.1.13",',
        '+  "zod": "0.1.14",',
      ].join('\n'),
    ),
    false,
  );

  // Any non-version field in docs/v0.9-public-contract.json must fail closed.
  assert.equal(
    isPureReleaseBumpDiff(
      ['docs/v0.9-public-contract.json'],
      [
        'diff --git a/docs/v0.9-public-contract.json b/docs/v0.9-public-contract.json',
        '@@ -22 +22 @@',
        '-      "description": "Old description 0.1.13",',
        '+      "description": "Old description 0.1.14",',
      ].join('\n'),
    ),
    false,
  );

  // Any .ts/.js file must fail closed.
  assert.equal(
    isPureReleaseBumpDiff(
      ['packages/core/package.json', 'packages/core/src/index.ts'],
      cleanBumpDiff,
    ),
    false,
  );

  // Mixed version transitions in the same commit must fail closed.
  assert.equal(
    isPureReleaseBumpDiff(
      ['packages/core/package.json', 'packages/cli/package.json'],
      [
        'diff --git a/packages/core/package.json b/packages/core/package.json',
        '@@ -3 +3 @@',
        '-  "version": "0.1.13",',
        '+  "version": "0.1.14",',
        'diff --git a/packages/cli/package.json b/packages/cli/package.json',
        '@@ -3 +3 @@',
        '-  "version": "0.1.13",',
        '+  "version": "0.1.15",',
      ].join('\n'),
    ),
    false,
  );

  // Missing diff text fails closed.
  assert.equal(isPureReleaseBumpDiff(['packages/core/package.json'], ''), false);

  // Release-bump fast-path scope keeps typecheck + packages/perf/consumer smoke while skipping shards/compiler/playwright/rust.
  const scope = resolveCiScope({
    eventName: 'push',
    changedFiles: cleanFiles,
    dependencyGraph: makeGraph(),
    isReleaseBumpOnly: true,
  });
  assert.deepEqual(scope, {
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
  });

  // workflow_dispatch never takes the release-bump fast-path.
  assert.equal(
    resolveCiScope({
      eventName: 'workflow_dispatch',
      changedFiles: cleanFiles,
      dependencyGraph: makeGraph(),
      isReleaseBumpOnly: true,
    }).full,
    true,
  );
});

test('isPureReleaseBumpDiff matches the real v0.1.14 release-bump commit and computePlaywrightShards narrows Chromium installs', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const changed = execFileSync(
    'git',
    ['diff-tree', '--no-commit-id', '--name-only', '-r', 'b6af24a183a9af5488ab63eef993bc2409f9d3dc'],
    { cwd: repoRoot, encoding: 'utf8' },
  ).split('\n').map((line) => line.trim()).filter(Boolean);
  const diffText = execFileSync(
    'git',
    ['show', '--unified=0', '--no-ext-diff', '--format=', 'b6af24a183a9af5488ab63eef993bc2409f9d3dc'],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(isPureReleaseBumpDiff(changed, diffText), true);

  const shards = computePlaywrightShards(repoRoot, CI_TEST_SHARD_COUNT);
  const indices = shards.split(',').filter(Boolean).map(Number);
  assert.ok(indices.length >= 1 && indices.length <= 2, `expected 1-2 Playwright shards out of ${CI_TEST_SHARD_COUNT}, got ${shards}`);
  for (const idx of indices) {
    assert.ok(idx >= 1 && idx <= CI_TEST_SHARD_COUNT);
  }
  assert.equal(computePlaywrightShards(repoRoot, CI_TEST_SHARD_COUNT, ['core']), '');
  assert.notEqual(computePlaywrightShards(repoRoot, CI_TEST_SHARD_COUNT, ['testing']), '');
});

test('gates tarball consumer smoke on packaging, public contract, CLI, scaffolding, and AI changes', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workspaceGraph = loadWorkspaceDependencyGraph(repoRoot);

  const narrowLeaf = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/tanstack-start/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(narrowLeaf.full, false);
  assert.equal(narrowLeaf.runFullTypecheck, false);
  assert.equal(narrowLeaf.runPackageConsumerSmoke, false);
  assert.deepEqual(narrowLeaf.typecheckUnits, ['package:dev', 'package:tanstack-start']);

  const rivetNarrow = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/runtime-rivet/src/delivery-loop.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(rivetNarrow.full, false);
  assert.equal(rivetNarrow.runPackageConsumerSmoke, false);
  assert.ok(rivetNarrow.typecheckUnits.includes('package:runtime-rivet'));
  assert.ok(rivetNarrow.typecheckUnits.length <= 10);

  for (const triggerFile of [
    'packages/tanstack-start/package.json',
    'docs/v0.9-public-contract.json',
    'packages/cli/src/main.ts',
    'packages/create-archimancy/src/index.ts',
    'packages/ai/src/index.ts',
  ]) {
    const scope = resolveCiScope({
      eventName: 'pull_request',
      changedFiles: [triggerFile],
      dependencyGraph: workspaceGraph,
    });
    assert.equal(scope.runPackageConsumerSmoke, true, `expected runPackageConsumerSmoke: true for ${triggerFile}`);
  }
});

test('workspace runtime dependency graph is acyclic and keeps blast radius tight', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workspaceGraph = loadWorkspaceDependencyGraph(repoRoot);
  const adj = workspaceGraph.runtimeReverseDependents;

  // Tarjan SCC on runtimeReverseDependents must find zero cycles (size > 1).
  let nextIndex = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const low = new Map();
  const cycles = [];
  const strongConnect = (node) => {
    indices.set(node, nextIndex);
    low.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of adj.get(node) ?? []) {
      if (!indices.has(next)) {
        strongConnect(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), indices.get(next)));
      }
    }
    if (low.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) cycles.push(component.sort());
    }
  };
  for (const pkg of workspaceGraph.packages) {
    if (!indices.has(pkg)) strongConnect(pkg);
  }
  assert.deepEqual(cycles, []);

  // Optional peerDependencies stay 1-hop only and do not create runtime fan-out.
  assert.equal(workspaceGraph.runtimeReverseDependents.get('runtime-postgres')?.has('archimancy'), false);
  assert.equal(workspaceGraph.devReverseDependents.get('runtime-postgres')?.has('archimancy'), true);
  assert.equal(workspaceGraph.runtimeReverseDependents.get('billing-stripe')?.has('billing'), false);
  assert.equal(workspaceGraph.devReverseDependents.get('billing-stripe')?.has('billing'), true);

  const deploymentScope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: [
      'packages/deployment-compiler/src/index.ts',
      'packages/deployment-typekro/src/index.ts',
    ],
    dependencyGraph: workspaceGraph,
  });
  assert.ok(
    deploymentScope.affectedPackages.length <= 20,
    `expected <= 20 affected packages for deployment-compiler + deployment-typekro, got ${deploymentScope.affectedPackages.length}`,
  );
  assert.ok(deploymentScope.affectedPackages.includes('deployment-compiler'));
  assert.ok(deploymentScope.affectedPackages.includes('deployment-typekro'));
  assert.equal(deploymentScope.affectedPackages.includes('runtime-rivet'), false);
  assert.equal(deploymentScope.affectedPackages.includes('runtime-postgres'), false);
  assert.equal(deploymentScope.affectedPackages.includes('testing'), false);
  assert.equal(deploymentScope.needPlaywright, false);

  const postgresScope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/runtime-postgres/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.ok(
    postgresScope.affectedPackages.length <= 20,
    `expected <= 20 affected packages for runtime-postgres, got ${postgresScope.affectedPackages.length}`,
  );
});
