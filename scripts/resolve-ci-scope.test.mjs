import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_TEST_SHARD_COUNT,
  computePlaywrightShards,
  FULL_CI_LABEL,
  loadWorkspaceDependencyGraph,
  parseCiLabels,
  resolveCiScope,
  shouldRunFullRemoteCi,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: true,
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
    runFullCi: true,
    full: true,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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
    runFullCi: false,
    full: false,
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

test('ci.yml contains no falsy-value ternaries and wires shared builds, cached Playwright, and 16 shards', () => {
  const ciPath = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'ci.yml');
  const ciYaml = readFileSync(ciPath, 'utf8');
  assert.doesNotMatch(ciYaml, /&&\s*(?:0|''|""|false)\s*\|\|/u);
  assert.match(ciYaml, /cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/u);
  assert.doesNotMatch(ciYaml, /release_bump_only/u);
  assert.doesNotMatch(ciYaml, /ARCHIMANCY_CI_BEFORE/u);
  assert.match(ciYaml, /fetch-depth:\s*0/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_AFFECTED_PACKAGES:.*&& '\*' \|\|/u);
  assert.match(ciYaml, /name:\s*Tests \(shard \$\{\{ matrix\.shard \}\}\/16\)/u);
  assert.match(ciYaml, /shard:\s*\[1,\s*2,\s*3,\s*4,\s*5,\s*6,\s*7,\s*8,\s*9,\s*10,\s*11,\s*12,\s*13,\s*14,\s*15,\s*16\]/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_SHARDS:\s*'16'/u);
  assert.match(ciYaml, /key:\s*workspace-dist-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}/u);
  assert.match(ciYaml, /key:\s*playwright-chromium-\$\{\{ runner\.os \}\}-\$\{\{ steps\.playwright-version\.outputs\.version \}\}/u);
  assert.match(ciYaml, /needs:\s*\[scope,\s*build\]/u);
  assert.match(ciYaml, /contains\(needs\.scope\.outputs\.playwright_shards,\s*format\(',\{0\},',\s*matrix\.shard\)\)/u);
  assert.doesNotMatch(ciYaml, /bun run test:implemented/u);
  assert.match(
    ciYaml,
    /- name: Install Playwright Chromium for diagram checks\n\s+if: needs\.scope\.outputs\.run_full_ci == 'true' && needs\.scope\.outputs\.need_playwright == 'true'/u,
  );
  assert.match(ciYaml, /name:\s*Typecheck \(shard \$\{\{ matrix\.shard \}\}\/3\)/u);
  assert.match(ciYaml, /ARCHIMANCY_TYPECHECK_SHARDS:\s*'3'/u);
  assert.match(ciYaml, /name:\s*Lint and contract checks/u);
  assert.match(ciYaml, /bun run check:examples:typecheck/u);
  assert.doesNotMatch(ciYaml, /bun run typecheck:examples/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_FULL_TYPECHECK_DONE:\s*'1'/u);
  assert.match(
    ciYaml,
    /- name: Scoped lint and fast contract checks\n\s+if: needs\.scope\.outputs\.run_full_ci == 'true' && needs\.scope\.outputs\.full != 'true' && needs\.scope\.outputs\.run_full_typecheck != 'true' && needs\.scope\.outputs\.typecheck_units != ''[\s\S]*?bun run check:module-boundaries/u,
  );
  assert.match(
    ciYaml,
    /- name: Lightweight PR static, hygiene, docs, and release checks\n\s+if: needs\.scope\.outputs\.run_full_ci != 'true'[\s\S]*?bun run check:release/u,
  );
  assert.match(
    ciYaml,
    /- name: Check docs Mermaid diagrams\n\s+if: needs\.scope\.outputs\.run_full_ci == 'true' && needs\.scope\.outputs\.full != 'true' && needs\.scope\.outputs\.run_full_typecheck != 'true' && needs\.scope\.outputs\.need_playwright == 'true'\n\s+run: bun run check:docs-diagrams/u,
  );
  assert.doesNotMatch(ciYaml, /ARCHIMANCY_TEST_MAX_WORKERS:/u);
  assert.doesNotMatch(ciYaml, /ARCHIMANCY_TEST_MAX_OLD_SPACE_MB:/u);
  assert.match(ciYaml, /name:\s*Compiler integration suites \(group \$\{\{ matrix\.group \}\}\/2\)/u);
  assert.match(ciYaml, /ARCHIMANCY_COMPILER_SUITE_GROUPS:\s*'2'/u);
  assert.match(
    ciYaml,
    /- name: Run v0\.9 foundation, scorecard, benchmarks, and package publish checks\n\s+if: needs\.scope\.outputs\.run_packages_and_perf == 'true' && needs\.scope\.outputs\.run_package_consumer_smoke == 'true'[\s\S]*?bun run check:publish-dry-run/u,
  );
  assert.match(
    ciYaml,
    /- name: Run fast v0\.9 foundation, scorecard, catalog, and evidence checks\n\s+if: needs\.scope\.outputs\.run_packages_and_perf == 'true' && needs\.scope\.outputs\.run_package_consumer_smoke != 'true'/u,
  );
  assert.match(
    ciYaml,
    /key:\s*rust-cargo-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('\*\*\/Cargo\.lock'\) \}\}/u,
  );
  assert.match(
    ciYaml,
    /package-consumer-smoke:\n\s+name:\s*Package consumer smoke\n\s+needs:\s*\[scope, build\]\n\s+if:\s*"!cancelled\(\) && needs\.scope\.result == 'success' && needs\.scope\.outputs\.run_full_ci == 'true' && \(needs\.build\.result == 'success' \|\| needs\.build\.result == 'skipped'\) && needs\.scope\.outputs\.run_package_consumer_smoke == 'true'"[\s\S]*?bun run check:package-consumer\n\s+node scripts\/check-ai-fresh-consumer\.mjs[\s\S]*?bun run check:package-audit/u,
  );
  assert.match(
    ciYaml,
    /- name: Run Rust checks\n\s+if: needs\.scope\.outputs\.run_rust == 'true'/u,
  );
});

test('computePlaywrightShards narrows Chromium installs to Playwright shards only', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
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

test('ci.yml puts PostgreSQL server binaries on PATH before test shards and keeps cancel-in-progress PR-only', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.match(workflow, /cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/u);
  const shardsStart = workflow.indexOf('  test-shards:');
  const compilerSuitesStart = workflow.indexOf('  test-compiler-suites:');
  assert.ok(shardsStart > -1 && compilerSuitesStart > shardsStart);
  const shardsSection = workflow.slice(shardsStart, compilerSuitesStart);
  const pgStepIndex = shardsSection.indexOf('- name: Add PostgreSQL server binaries to PATH');
  const runShardIndex = shardsSection.indexOf('- name: Run implemented test shard');
  assert.ok(pgStepIndex > -1 && runShardIndex > pgStepIndex);
  const pgStep = shardsSection.slice(pgStepIndex, runShardIndex);
  assert.match(pgStep, /if: needs\.scope\.outputs\.full == 'true' \|\| needs\.scope\.outputs\.affected_packages != ''/u);
  assert.match(pgStep, /\/usr\/lib\/postgresql\/\*\/bin/u);
  assert.match(pgStep, /GITHUB_PATH/u);
  assert.match(pgStep, /apt-get install -y --no-install-recommends postgresql/u);
  for (const binary of ['initdb', 'postgres', 'pg_ctl', 'psql']) {
    assert.match(pgStep, new RegExp(`command -v ${binary} && ${binary} --version`, 'u'));
  }
});

test('gates full remote CI to push, workflow_dispatch, release/* PRs, run-full-ci label, and fails closed on missing/unknown events', () => {
  const fullExpected = {
    runFullCi: true,
    full: true,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: true,
    runPackagesAndPerf: true,
    runPackageConsumerSmoke: true,
    runFullTypecheck: true,
    runRust: true,
    needPlaywright: true,
  };
  const lightExpected = {
    runFullCi: false,
    full: false,
    affectedPackages: [],
    typecheckUnits: [],
    runCompilerSuites: false,
    runPackagesAndPerf: false,
    runPackageConsumerSmoke: false,
    runFullTypecheck: false,
    runRust: false,
    needPlaywright: false,
  };
  const graph = makeGraph();

  // Label parsing supports arrays of strings/objects, JSON array strings, CSV, null, and invalid JSON.
  assert.deepEqual(parseCiLabels(['bug', FULL_CI_LABEL]), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels([{ name: FULL_CI_LABEL }, { name: 'docs' }]), [FULL_CI_LABEL, 'docs']);
  assert.deepEqual(parseCiLabels(`["bug","${FULL_CI_LABEL}"]`), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels(`bug, ${FULL_CI_LABEL}`), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels('null'), []);
  assert.deepEqual(parseCiLabels(''), []);
  assert.deepEqual(parseCiLabels('[invalid'), []);

  // Push to main and workflow_dispatch run full remote CI.
  assert.equal(shouldRunFullRemoteCi({ eventName: 'push', headRef: 'main', labels: [] }), true);
  assert.deepEqual(
    resolveCiScope({ eventName: 'push', headRef: 'main', labels: [], changedFiles: ['README.md'], dependencyGraph: graph, gateRemoteCi: true }),
    fullExpected,
  );
  assert.equal(shouldRunFullRemoteCi({ eventName: 'workflow_dispatch', headRef: 'feat/foo', labels: [] }), true);
  assert.deepEqual(
    resolveCiScope({ eventName: 'workflow_dispatch', headRef: 'feat/foo', labels: [], changedFiles: [], dependencyGraph: graph, gateRemoteCi: true }),
    fullExpected,
  );

  // Release-prep PRs (release/*) run full remote CI even without labels.
  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', headRef: 'release/v0.1.23', labels: [] }), true);
  assert.deepEqual(
    resolveCiScope({ eventName: 'pull_request', headRef: 'release/v0.1.23', labels: [], changedFiles: ['package.json'], dependencyGraph: graph, gateRemoteCi: true }),
    fullExpected,
  );
  // Bare "release/" with no branch name suffix does not match release/*.
  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', headRef: 'release/', labels: [] }), false);

  // PR carrying run-full-ci label runs full remote CI.
  for (const labelInput of [
    [FULL_CI_LABEL],
    [{ name: FULL_CI_LABEL }],
    JSON.stringify(['documentation', FULL_CI_LABEL]),
    `documentation,${FULL_CI_LABEL}`,
  ]) {
    assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', headRef: 'feat/foo', labels: labelInput }), true);
    assert.deepEqual(
      resolveCiScope({ eventName: 'pull_request', headRef: 'feat/foo', labels: labelInput, changedFiles: ['packages/leaf-pkg/src/index.ts'], dependencyGraph: graph, gateRemoteCi: true }),
      fullExpected,
    );
  }

  // Ordinary unlabeled (or unrelated-label) PRs run lightweight checks only.
  for (const headRef of ['feat/foo', 'fix/bar', 'chore/cleanup']) {
    assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', headRef, labels: ['enhancement'] }), false);
    assert.deepEqual(
      resolveCiScope({ eventName: 'pull_request', headRef, labels: ['enhancement'], changedFiles: ['packages/core/src/graph.ts', 'crates/x/src/main.rs'], dependencyGraph: graph, gateRemoteCi: true }),
      lightExpected,
    );
  }

  // Fail-closed: missing, empty, or unknown event names run full remote CI.
  for (const eventName of [undefined, '', 'schedule', 'merge_group', 'unknown_event']) {
    assert.equal(shouldRunFullRemoteCi({ eventName, headRef: 'feat/foo', labels: [] }), true);
    assert.deepEqual(
      resolveCiScope({ eventName, headRef: 'feat/foo', labels: [], changedFiles: ['README.md'], dependencyGraph: graph, gateRemoteCi: true }),
      fullExpected,
    );
  }

  // Workflow wiring: labeled trigger, scope guard, run_full_ci output, and all heavy jobs gated.
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.match(workflow, /types:\s*\[opened,\s*synchronize,\s*reopened,\s*labeled\]/u);
  assert.match(
    workflow,
    /group:\s*ci-\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*\(github\.event_name == 'pull_request' && github\.event\.action == 'labeled' && github\.event\.label\.name != 'run-full-ci'\) && format\('noop-\{0\}', github\.run_id\) \|\| github\.ref\s*\}\}/u,
  );
  assert.match(workflow, /github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'run-full-ci'/u);
  assert.match(workflow, /run_full_ci:\s*\$\{\{\s*steps\.resolve\.outputs\.run_full_ci\s*\}\}/u);
  assert.match(workflow, /ARCHIMANCY_CI_HEAD_REF:\s*\$\{\{\s*github\.head_ref\s*\}\}/u);
  assert.match(workflow, /ARCHIMANCY_CI_LABELS:\s*\$\{\{\s*toJSON\(github\.event\.pull_request\.labels\.\*\.name\)\s*\}\}/u);
  for (const jobName of ['build', 'typecheck', 'test-shards', 'test-compiler-suites', 'packages-and-perf', 'package-consumer-smoke', 'rust']) {
    const start = workflow.indexOf(`  ${jobName}:`);
    assert.ok(start > -1, `missing job ${jobName}`);
    const header = workflow.slice(start, start + 400);
    assert.match(header, /needs\.scope\.outputs\.run_full_ci == 'true'/u, `expected ${jobName} gated on run_full_ci == 'true'`);
  }
});
