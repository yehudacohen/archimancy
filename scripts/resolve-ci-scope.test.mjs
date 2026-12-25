import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadWorkspaceDependencyGraph, resolveCiScope } from './resolve-ci-scope.mjs';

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
    affectedPackages: ['dev', 'leaf-pkg'],
    runCompilerSuites: false,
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
    affectedPackages: ['deployment-compiler', 'deployment-contract', 'deployment-typekro', 'dev'],
    runCompilerSuites: false,
    runRust: false,
    needPlaywright: false,
  });
});

test('changing core pulls in compiler and enables compiler suites', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/core/src/graph.ts'],
    dependencyGraph: makeGraph(),
  });
  assert.equal(scope.full, false);
  assert.equal(scope.runCompilerSuites, true);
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
    affectedPackages: [],
    runCompilerSuites: true,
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
  assert.equal(scope.full, true);
  assert.equal(scope.runCompilerSuites, true);
  assert.equal(scope.runRust, true);
  assert.equal(scope.needPlaywright, true);
});

test('changed Rust file enables runRust without forcing full JS suite', () => {
  const scope = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['crates/archimancy-operator-host/src/main.rs'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(scope, {
    full: false,
    affectedPackages: [],
    runCompilerSuites: false,
    runRust: true,
    needPlaywright: false,
  });
});

test('docs-only change produces minimal scope and enables playwright for docs-site', () => {
  const readmeOnly = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['README.md'],
    dependencyGraph: makeGraph(),
  });
  assert.deepEqual(readmeOnly, {
    full: false,
    affectedPackages: [],
    runCompilerSuites: false,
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
    affectedPackages: [],
    runCompilerSuites: false,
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
    affectedPackages: [],
    runCompilerSuites: false,
    runRust: false,
    needPlaywright: true,
  });
});

test('transitively affecting a Playwright test package enables needPlaywright', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const workspaceGraph = loadWorkspaceDependencyGraph(repoRoot);

  const deploymentCompiler = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/deployment-compiler/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(deploymentCompiler.full, false);
  assert.ok(deploymentCompiler.affectedPackages.includes('testing'));
  assert.equal(deploymentCompiler.needPlaywright, true);

  const directReact = resolveCiScope({
    eventName: 'pull_request',
    changedFiles: ['packages/react/src/index.ts'],
    dependencyGraph: workspaceGraph,
  });
  assert.equal(directReact.full, false);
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
    affectedPackages: ['dev', 'testing', 'upstream'],
    runCompilerSuites: false,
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
    assert.equal(scope.runRust, true, `expected runRust: true for ${file}`);
    assert.equal(scope.needPlaywright, true, `expected needPlaywright: true for ${file}`);
  }
});

test('ci.yml contains no falsy-value GitHub Actions ternary expressions', () => {
  const ciPath = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'ci.yml');
  const ciYaml = readFileSync(ciPath, 'utf8');
  assert.doesNotMatch(ciYaml, /&&\s*(?:0|''|""|false)\s*\|\|/u);
  assert.match(ciYaml, /fetch-depth:\s*0/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_AFFECTED_PACKAGES:.*&& '\*' \|\|/u);
  assert.match(
    ciYaml,
    /- name: Install Playwright Chromium for diagram checks\n\s+run: bunx playwright install chromium --with-deps/u,
  );
  assert.match(
    ciYaml,
    /- name: Install Playwright Chromium\n\s+if: needs\.scope\.outputs\.full == 'true' \|\| needs\.scope\.outputs\.need_playwright == 'true'\n\s+run: bunx playwright install chromium --with-deps/u,
  );
});
